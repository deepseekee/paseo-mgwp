import {pageSocket} from './config.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {Notice,chatOK,windowAction} from './launcher.mjs';
import {selected,confirmChat} from './routes.mjs';
import {attachmentState,attachFilesToPage} from './transport.mjs';
import {chooseModel,evaluate,modelState,waitForDocument} from './browser.mjs';

const stop=message=>{throw new Notice(message);};
const pause=(ms,signal)=>sleep(ms,undefined,{signal});

export function holdFocus(page,signal,Socket=WebSocket){
  signal.throwIfAborted();
  if(!/^[a-f0-9]{32}$/i.test(page?.id))throw new Notice('전용 입력 탭을 확인할 수 없습니다.');
  return new Promise((resolve,reject)=>{
    const ws=new Socket(pageSocket+page.id);
    let ready=false,closed=false;
    const stop=()=>{
      if(closed)return;
      closed=true;
      clearTimeout(timer);
      signal.removeEventListener('abort',stop);
      try{
        if(ready&&ws.readyState===1)ws.send(JSON.stringify({id:2,method:'Emulation.setFocusEmulationEnabled',params:{enabled:false}}));
      }catch{}
      try{ws.close();}catch{}
      if(!ready)reject(new Notice('전용 Chrome의 백그라운드 입력을 준비할 수 없습니다. 질문은 전송하지 않았습니다.'));
    };
    const timer=setTimeout(stop,3500);
    signal.addEventListener('abort',stop,{once:true});
    ws.onerror=ws.onclose=stop;
    ws.onopen=()=>{
      if(closed)return;
      try{ws.send(JSON.stringify({id:1,method:'Emulation.setFocusEmulationEnabled',params:{enabled:true}}));}catch{stop();}
    };
    ws.onmessage=e=>{
      if(closed||ready)return;
      try{
        const m=JSON.parse(e.data);
        if(m.id!==1)return;
        if(!m.result||m.error||signal.aborted)return stop();
        ready=true;clearTimeout(timer);
        resolve(stop);
      }catch{stop();}
    };
  });
}

// Serialized into the bound tab. A decision requires a separate round trip
// and the same live pair of buttons, turn marker, workspace and card text.
export function composer(url,{op,text='',marker,mentionMGWP,workspace,decision,recover=false,decisions=[]}){
  if(location.href!==url)return {moved:true};
  const visible=e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden'&&
    !e.closest('[inert],[hidden],[aria-hidden=true],nav,aside');
  const all=(root,sel)=>Array.from(root.querySelectorAll(sel)).filter(visible);
  const name=b=>(b.getAttribute('aria-label')||b.title||b.innerText||'').trim();
  const controls=all(document,'button,[role=button]');
  const buttons=controls.filter(b=>!b.closest('user-query,model-response,message-content,.markdown'));
  const busy=buttons.some(b=>!b.disabled&&b.getAttribute('aria-disabled')!=='true'&&
    (!b.checkVisibility||b.checkVisibility({opacityProperty:true,visibilityProperty:true}))&&
    (b.matches('[data-test-id=stop-button],.stop-button')||/^(?:stop(?: response| generating(?: response)?| generation)?|(?:응답 |생성 |답변 생성 )?중지)(?:\s*\(esc\))?$/i.test(name(b))));
  if(buttons.some(b=>!b.disabled&&b.getAttribute('aria-disabled')!=='true'&&
    /^(?:allow(?: once| this time| for this chat)?|deny|don['’]t allow|허용|거부|이번만 허용)$/i.test(name(b))))return {blocked:'승인 요청'};
  if(all(document,'dialog[open],[role=dialog][aria-modal=true]').length)return {blocked:'대화상자'};
  if(op==='continuity'){
    const last=all(document,'user-query,[data-test-id=user-query],[id^="user-query-content-"]').at(-1);
    return !busy&&!!marker&&!!last?.textContent.includes(marker);
  }
  if(op==='reply'||op==='decision'){
    const queries=all(document,'user-query,[data-test-id=user-query],[id^="user-query-content-"]')
      .filter(e=>!e.parentElement?.closest?.('user-query,[data-test-id=user-query],[id^="user-query-content-"]'));
    const query=queries.at(-1);
    const index=queries.findLastIndex(q=>q.textContent.includes(marker));
    if(index<0)return {waiting:true,phase:'marker'};
    // Gemini inserts a synthetic user-query after a card click. Only follow the
    // exact sequence we clicked on this turn, never an unrelated later prompt.
    const followups=queries.slice(index+1);
    if(followups.length&&(!workspace||followups.length!==decisions.length||followups.some((q,i)=>{
      const label=decisions[i];
      const value=(q.innerText||'').trim().replace(/^(?:You said|내가 한 말|내가 보낸 메시지)\s*/i,'').replace(/\s+/g,' ');
      return !label||!(value===label||value===label+' '+label);
    })))return {waiting:true,phase:'marker'};
    const after=e=>Boolean(query.compareDocumentPosition(e)&Node.DOCUMENT_POSITION_FOLLOWING);
    const container=all(document,'model-response,[data-test-id=model-response]').filter(after).at(-1);
    const choices=controls.filter(b=>!b.disabled&&b.getAttribute('aria-disabled')!=='true'&&
      !b.closest('user-query,pre,code,model-thoughts')&&after(b));
    const matches=re=>choices.filter(b=>[name(b),b.innerText?.trim()].some(v=>re.test(v)));
    const yes=matches(/^(?:allow(?: once| this time| for this chat)?|(?:이번만 |한 번 |이번 대화에서 )?허용)$/i);
    const no=matches(/^(?:deny|decline|don['’]t allow|거부|거절|허용 안 ?함)$/i);
    if(yes.length||no.length||op==='decision'){
      const blocked={blocked:'승인 요청'};
      const [allow]=yes,[deny]=no;
      if(!workspace||yes.length!==1||no.length!==1||allow===deny||
        !container?.contains(allow)||!container.contains(deny)||
        !/^(allow(?: once)?|허용|이번만 허용|한 번 허용)$/i.test(allow.innerText?.trim())||
        !/^(deny|don['’]t allow|거절|거부|허용 안 ?함)$/i.test(deny.innerText?.trim()))return blocked;
      const modern=allow.closest('remy-confirmation-card-v2');
      if(modern){
        if(!modern.contains(deny)||!/^MGWP$/im.test(modern.innerText))return blocked;
        const rows=all(modern,'.body-row--disclosure[role=button][aria-expanded=false]');
        // Reveal arguments only. Permission buttons are never disclosure rows.
        if(op==='reply'&&rows.length===1&&rows[0].tagName==='DIV'&&
          /^(?:Let Gemini use (?:read file|list project|search project|create file|edit file)\?|.*(?:파일 읽기|파일 만들기|파일 수정|프로젝트 검색|프로젝트 목록).*\?)$/i.test(name(rows[0]))){
          const expanded=Symbol.for('mgwp.disclosure');
          if(!rows[0][expanded]){
            rows[0][expanded]=true;
            rows[0].click();
            return {waiting:true,phase:'details'};
          }
        }
      }
      let card=modern||allow.parentElement;
      while(!modern&&card&&card!==container&&(!card.contains(deny)||!card.innerText.includes(workspace)||!card.innerText.includes('MGWP')))card=card.parentElement;
      const raw=card?.innerText?.trim()||'';
      if(!card||raw.length>8000||!raw.includes('MGWP')||
        raw.match(/^\s*workspace\s*:\s*(\S+)\s*$/im)?.[1]!==workspace||
        (raw.match(/^\s*workspace\s*:/gim)||[]).length!==1||
        !/\b(?:read[ _]file|list[ _]project|search[ _]project|create[ _]file|edit[ _]file)\b/i.test(raw))return blocked;
      const details=raw.replaceAll(workspace,'[현재 작업]');
      const slot=Symbol.for('mgwp.webApproval');
      const prior=allow[slot];
      if(op==='decision'){
        if(!prior||prior.token!==decision?.token||prior.deny!==deny||prior.card!==card||
          prior.raw!==raw||details!==decision.details||prior.used||!['allow','deny'].includes(decision.action))return blocked;
        prior.used=true;
        const button=decision.action==='allow'?allow:deny;
        const label=button.innerText.trim();
        button.click();
        return {clicked:true,label};
      }
      if(prior?.used)return {waiting:true};
      const token=crypto.randomUUID();
      allow[slot]={token,deny,card,raw};
      return {...blocked,approval:{details,token}};
    }
    // Gemini can render the confirmation text and footer before enabling buttons.
    if(workspace&&container?.querySelector?.('remy-confirmation-card-v2'))
      return {waiting:true,phase:'details'};
    if(busy){
      if(!container)return {busy:true,phase:'submitted'};
      const connecting=workspace&&/^(?:Connecting to MGWP|MGWP에 연결 중)[.…]*$/i.test(container?.innerText?.trim());
      return {busy:true,phase:connecting?'connecting':'generating'};
    }
    if(container?.matches?.('[loading]:not([loading="false"]),[aria-busy=true]')||
      (container?.querySelectorAll&&all(container,'mat-progress-spinner,[role=progressbar]').some(e=>
        !e.closest('model-thoughts,thoughts-container,pre,code,[data-test-id*=thought]'))))
      return {busy:true,phase:'loading'};
    const candidates=all(container||document,'message-content,[id^="model-response-message-content"],.markdown')
      .filter(e=>after(e)&&!e.closest('model-thoughts,thoughts-container,[data-test-id*=thought],user-query'));
    let body=candidates.filter(e=>!candidates.some(p=>p!==e&&p.contains(e))).at(-1);
    let recovered=false;
    // Alternate Gemini layouts can have a complete footer but no message-content.
    // Read only a unique answer region under this turn. Never parse it as a tool.
    if(recover&&!body?.innerText?.trim()&&container&&
      all(container,'response-footer,[data-test-id=response-footer]').length){
      const regions=all(container,'response-content,.response-content,[data-test-id=response-content]')
        .filter(e=>after(e)&&!e.closest('model-thoughts,thoughts-container,[data-test-id*=thought],user-query')&&
          !e.querySelector('model-thoughts,thoughts-container,[data-test-id*=thought],button,[role=button],pre,code-block'));
      if(regions.length===1){body=regions[0];recovered=true;}
    }
    if(!body)return {waiting:true,phase:container?'body':'container'};
    // The stop button can disappear before Gemini reveals the last paragraphs.
    if(body.querySelector('.markdown.animate .pending'))return {rendering:true};
    const raw=body.innerText?.trim();
    if(!raw)return {waiting:true,phase:'empty'};
    if(workspace&&(body.querySelector?.('remy-confirmation-card-v2')||
      raw.includes('Choose to let Gemini take action on this app without asking again')))
      return {waiting:true,phase:'details'};
    if(workspace&&raw.includes(workspace))return {waiting:true,phase:'tool'};
    if(raw.length>240000)return {blocked:'응답 길이 제한 초과'};
    // Gemini turns Markdown fences into code widgets. Recover JSON only if
    // the entire response is a single code block, with no surrounding prose.
    let code=null;
    const blocks=all(body,'pre,code-block').filter(e=>!e.parentElement.closest('pre,code-block'));
    if(blocks.length===1){
      const copy=body.cloneNode(true);
      copy.querySelectorAll('pre,code-block,button,style,script,[aria-hidden=true]').forEach(e=>e.remove());
      if(!copy.textContent.trim())code=(blocks[0].querySelector('code')||blocks[0].querySelector('pre')||blocks[0]).textContent.trim();
    }
    const done=!!container?.querySelector('[data-test-id*=copy],copy-button,button[aria-label*="Copy" i],button[aria-label*="복사"],response-footer');
    // Only the original text and isolated code widget may drive the local
    // protocol. Reconstruct Markdown separately for the Paseo timeline.
    const tick=String.fromCharCode(96);
    const delimiter=(value,min)=>tick.repeat((value.match(/\x60+/g)||[]).reduce((n,s)=>Math.max(n,s.length+1),min));
    // Merge adjacent block margins without changing blank lines in source code.
    const children=node=>Array.from(node.childNodes,format).reduce((out,line)=>{
      if(out.endsWith('\n\n')){
        if(!line.trim())return out;
        return out+line.trimStart();
      }
      return out+line;
    },'');
    const block=value=>value?'\n\n'+value+'\n\n':'';
    function format(node){
      if(node.nodeType===3)return node.data.replace(/[\t\r\n ]+/g,' ');
      if(node.nodeType!==1||node.matches('button,style,script,svg,gem-icon-button,gem-popover,[role=button],[hidden],[aria-hidden=true],model-thoughts,thoughts-container'))return '';
      const style=getComputedStyle(node);
      if(style.display==='none'||style.visibility==='hidden')return '';
      const tag=node.tagName;
      // Gemini's visible KaTeX subtree is aria-hidden and may duplicate MathML.
      const math=node.getAttribute('data-math');
      if(math){
        const expression=math.replace(/\\mathbf\{([0-9.,+-]+)\}/g,'**$1**');
        return /[\\^_{}]/.test(expression)?'$'+math+'$':expression;
      }
      if(tag==='BR')return '  \n';
      if(tag==='HR')return block('---');
      if(tag==='CODE-BLOCK'||tag==='PRE'||tag==='CODE'){
        const source=node.querySelector('code')||node.querySelector('pre')||node;
        const value=source.textContent.replace(/\n$/,'');
        const inline=tag==='CODE',fence=delimiter(value,inline?1:3);
        if(inline){
          const pad=value.startsWith(tick)||value.endsWith(tick)?' ':'';
          return fence+pad+value+pad+fence;
        }
        const lang=source.getAttribute('data-code-language')||'';
        return block(fence+(/^[\w+#.-]{1,32}$/.test(lang)&&lang!=='unset'?lang:'')+'\n'+value+'\n'+fence);
      }
      if(tag==='TABLE'){
        const rows=Array.from(node.rows,r=>Array.from(r.cells,c=>children(c).trim().replace(/\n+/g,' ').replace(/\|/g,'\\|')));
        if(!rows[0]?.length)return '';
        rows.splice(1,0,rows[0].map(()=>'---'));
        return block(rows.map(row=>'| '+row.join(' | ')+' |').join('\n'));
      }
      if(tag==='UL'||tag==='OL'){
        let index=node.start;
        return block(Array.from(node.children).filter(li=>li.tagName==='LI').map(li=>{
          const prefix=tag==='OL'?(index++)+'. ':'- ';
          return prefix+children(li).trim().replace(/\n+/g,'\n'+' '.repeat(prefix.length));
        }).join('\n'));
      }
      const content=children(node);
      const value=content.trim();
      if(!value)return content;
      const wrap=mark=>content.replace(value,()=>mark+value+mark);
      if(/^H[1-6]$/.test(tag))return block('#'.repeat(Number(tag[1]))+' '+value);
      if(tag==='P')return block(value);
      if(tag==='BLOCKQUOTE')return block(value.replace(/^/gm,'> '));
      if(tag==='B'||tag==='STRONG')return wrap('**');
      if(tag==='I'||tag==='EM')return wrap('*');
      if(tag==='A'&&/^https?:\/\//i.test(node.href)&&!/[<>\r\n]/.test(node.href))
        return '['+value.replace(/([\[\]])/g,'\\$1')+'](<'+node.href+'>)';
      return content;
    }
    let markdown;
    if(body.querySelector('h1,h2,h3,h4,h5,h6,b,strong,em,i,pre,code,code-block,ol,ul,table,blockquote,a[href],hr,[data-math]')){
      markdown=children(body).trim();
      if(markdown.length>240000)markdown=null;
    }
    return {raw,code,done,markdown,recovered};
  }
  if(busy)return {busy:true};
  const boxes=all(document,'rich-textarea [contenteditable=true],.ql-editor[contenteditable=true],input-area-v2 textarea,[role=textbox][contenteditable=true]')
    .filter(e=>!e.closest('[role=dialog],user-query,model-response,message-content')&&!e.matches('.ql-clipboard')&&!e.disabled);
  const editors=boxes.filter(e=>!boxes.some(c=>c!==e&&e.contains(c)));
  if(editors.length!==1)return {waiting:true};
  const box=editors[0];
  const app='MGWP';
  const chips=box.querySelectorAll('[data-at-mention-chip="true"]');
  const isApp=chip=>chip.getAttribute('data-doc-chip-title')===app&&
    !!chip.getAttribute('data-mention-tool-name')&&chip.textContent.trim()===app;
  const hasApp=chips.length===1&&isApp(chips[0]);
  // innerText loses list markers and inserts extra blank lines. Quill stores
  // each plain line in one paragraph, with FEFF guards around the app chip.
  const draft=()=>{
    const lines=Array.from(box.children);
    return box.value??(lines.length&&lines.every(line=>line.tagName==='P')
      ?lines.map(line=>line.textContent).join('\n'):box.innerText);
  };
  const owner=Symbol.for('paseo.mgwp.draft');
  // Quill parses list prefixes on paste and may also turn literal app names
  // in an old transcript into more chips. Keep offsets unchanged so that
  // only the protected characters can be restored after the paste commits.
  const guarded=text.replace(/[@＠]MGWP\b|@|^[ \t]*(?:[-*+•·]|\d+[.)])(?=\s|$)/gim,
    token=>/^[@＠]/.test(token)?'\u2060'.repeat(token.length):token.slice(0,-1)+'\u2060');
  if(op==='mention'||(op==='insert'&&!mentionMGWP)){
    if(chips.length||draft())return {blocked:'기존 초안'};
    box.focus({preventScroll:true});
    if(document.activeElement!==box||draft())return {blocked:'입력창 변경'};
    box[owner]={marker};
    const ok=document.execCommand('insertText',false,op==='mention'?'@'+app:guarded);
    if(!ok&&!draft().trim())return {blocked:'입력 실패'};
    return {inserted:true};
  }
  const state=box[owner];
  if(!state||state.marker!==marker)return {blocked:'입력창 변경'};
  const value=draft();
  const appOnly=hasApp&&/^\ufeff?MGWP\ufeff? ?$/.test(value);
  const body=hasApp?value.replace(/^\ufeff?MGWP\ufeff? /,''):value;
  if(op==='discard'){
    // Only the same editor in this exact request may be cleared. Keep any
    // edits made since the paste, including edits to whitespace or the chip.
    const pending=mentionMGWP&&(appOnly||(!chips.length&&value==='@'+app));
    if(state.pasting&&pending)return {waiting:true};
    const converted=chips.length>Number(mentionMGWP)&&Array.from(chips).every(isApp)&&
      (mentionMGWP?value.replace(/^\ufeff?MGWP\ufeff? /,''):value).replaceAll('\ufeffMGWP\ufeff','@MGWP')===text;
    const ours=mentionMGWP?hasApp&&(body===guarded||body===text||state.snapshot===value)
      :!chips.length&&(body===text||body===guarded);
    if(!pending&&!ours&&!converted){delete box[owner];return {preserved:true};}
    box.focus({preventScroll:true});
    if(document.activeElement!==box||draft()!==value)return {preserved:true};
    if(box.select)box.select();
    else window.getSelection().selectAllChildren(box);
    document.execCommand('delete',false);
    delete box[owner];
    return {cleared:!draft().trim()};
  }
  if(op==='insert'){
    if(value==='@'+app&&!chips.length)return {waiting:true};
    if(!appOnly)return {blocked:'@MGWP 앱 선택 실패'};
    if(document.activeElement!==box)return {blocked:'입력창 변경'};
    const selection=window.getSelection();
    const line=chips[0].closest('p');
    if(!line||!box.contains(line)||!selection)return {blocked:'앱 뒤 입력 위치 확인 실패'};
    selection.collapse(line,line.childNodes.length);
    const data=new DataTransfer();
    data.setData('text/plain',' '+guarded);
    // Remember the first editor-produced draft for rollback if Gemini
    // reformats it. Later changes must never become the rollback baseline.
    state.pasting=true;
    const observer=new MutationObserver(()=>{
      const first=draft();
      if(!first.includes(marker))return;
      observer.disconnect();
      state.pasting=false;
      state.snapshot=first;
    });
    observer.observe(box,{subtree:true,childList:true,characterData:true});
    setTimeout(()=>{observer.disconnect();state.pasting=false;},1500);
    box.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
    return {inserted:true};
  }
  if(mentionMGWP&&!hasApp)return {blocked:'@MGWP 앱 선택이 변경됐습니다.'};
  if(mentionMGWP&&appOnly&&state.pasting)return {waiting:true};
  if(!mentionMGWP&&chips.length)return {blocked:'앱 선택이 변경됐습니다.'};
  if(op!=='send'||(body!==text&&body!==guarded))return {blocked:'전송 전 초안 변경'};
  const area=box.closest('input-area-v2,input-area,chat-input,[data-test-id=input-area],[data-test-id=chat-input],form');
  const send=buttons.filter(b=>(!area||area.contains(b))&&!b.disabled&&b.getAttribute('aria-disabled')!=='true'&&
    (/^(send|send message|send prompt|submit|보내기|전송|메시지 보내기|프롬프트 전송)(?:\s*\(enter\))?$/i.test(name(b))||
      b.matches('[data-test-id=send-button],.send-button')&&!/stop|중지/i.test(name(b))));
  if(send.length!==1)return {waiting:true};
  if(guarded!==text&&body===guarded){
    if(state.restored)return {blocked:'본문 서식 확인 실패'};
    const lines=text.split('\n');
    const nodes=[];
    // The first paragraph contains only the optional app and our marker.
    for(let i=1;i<lines.length;i++){
      const line=box.children[i];
      if(!line||line.tagName!=='P')return {blocked:'본문 서식 확인 실패'};
      if(line.textContent===lines[i])continue;
      let offset=0;
      const walker=document.createTreeWalker(line,NodeFilter.SHOW_TEXT);
      while(walker.nextNode()){
        const node=walker.currentNode;
        const original=lines[i].slice(offset,offset+node.length);
        if(node.data!==original)nodes.push([node,original]);
        offset+=node.length;
      }
      if(offset!==lines[i].length)return {blocked:'본문 서식 확인 실패'};
    }
    state.restored=true;
    for(const [node,original] of nodes)node.data=original;
    // Let Quill commit its mutation records, then recheck the entire editor
    // in the same task before a delayed app suggestion can change the text.
    return Promise.resolve().then(()=>composer(url,{op,text,marker,mentionMGWP}));
  }
  delete box[owner];
  send[0].click();
  return {sent:true};
}

export async function ready(signal,notify,timeout=60000){
  const start=Date.now();
  let announced=false,reason;
  for(let attempt=0;;attempt++){
    signal.throwIfAborted();
    const page=await selected(signal);
    if(!attempt)await waitForDocument(page,signal);
    const state=await evaluate(page,attachmentState,true,signal);
    if(state?.ok){
      if(state.previewsBefore)stop('입력창에 기존 첨부가 있습니다. 전용 탭을 확인하세요.');
      return page;
    }
    reason=state?.reason;
    if(reason==='승인 요청이 열려 있습니다.'){
      await windowAction('show',signal).catch(()=>false);
      stop('이전 Gemini 승인 요청이 남아 있습니다. 전용 Chrome에서 해당 요청을 거절한 뒤 다시 요청하세요. 이번 메시지는 전송하지 않았습니다.');
    }
    if(!/입력창을 확인|응답 생성 중/.test(reason||''))stop(reason||'입력창을 확인하세요.');
    if(attempt===3&&await windowAction('signin',signal)){
      await windowAction('show',signal);
      stop('전용 Chrome에서 Gemini에 로그인하고 다시 요청하세요.');
    }
    const elapsed=Date.now()-start;
    if(elapsed>=timeout)break;
    if(!announced&&elapsed>=12000){
      announced=true;
      notify?.((reason.includes('응답 생성 중')?'Gemini에서 이전 응답을 생성 중입니다.':'Gemini 입력창을 준비하고 있습니다.')+' 같은 탭에서 기다리는 중입니다.');
    }
    await pause(Math.min(300,timeout-elapsed),signal);
  }
  stop((reason.includes('응답 생성 중')?'이전 Gemini 응답이 아직 생성 중입니다.':'Gemini 입력창을 '+timeout/1000+'초 동안 확인하지 못했습니다. 전용 Chrome의 로딩과 로그인 상태를 확인하세요.')+' 이번 메시지는 전송하지 않았습니다.');
}

export async function sendMessage(req,text,files,validate,options={}){
  // Some background chats mount the model switcher only after a focus transition.
  const page=await selected(req.signal);
  let release=await holdFocus(page,req.signal);
  const resetFocus=async()=>{
    release();
    await pause(1600,req.signal);
    const current=await selected(req.signal);
    if(current.id!==page.id||current.url!==page.url)stop('대화 탭이 변경되어 전송하지 않았습니다.');
    release=await holdFocus(current,req.signal);
  };
  try{return await sendFocused({...req,resetFocus},text,files,validate,options);}
  finally{release();}
}

async function sendFocused({model,level,signal,onDispatch,notify,ask,trace,resetFocus},text,files,validate,{mentionMGWP=false,workspace,onApproval}){
  const marker='[MGWP '+randomUUID()+']';
  const page=await ready(signal,notify);
  const label=await chooseModel(model,level,signal,{trace,resetFocus,ready:()=>ready(signal,notify,24000)});
  const expected=await modelState(signal);
  if(typeof text==='function')text=await text({page,expected,marker,
    matches:previous=>evaluate(page,composer,{op:'continuity',marker:previous},signal)});
  text=marker+'\n'+text.replace(/\r\n?/g,'\n').replace(/\n+$/,'');
  const input={text,marker,mentionMGWP};
  await validate();
  await ready(signal,notify,24000);
  if(files.length)await attachFilesToPage(await selected(signal),files,page.url,signal);
  let dispatched=false;
  try{
    if(mentionMGWP){
      const mention=await evaluate(await selected(signal),composer,{op:'mention',marker},signal);
      if(!mention?.inserted)stop('Gemini 앱 선택 중단 · '+(mention?.blocked||'입력창을 확인하세요.'));
    }
    let inserted;
    // App suggestions can finish loading well after the editor is ready.
    for(let n=0;n<(mentionMGWP?60:1);n++){
      if(mentionMGWP)await pause(200,signal);
      inserted=await evaluate(await selected(signal),composer,{op:'insert',...input},signal);
      if(!inserted?.waiting)break;
    }
    if(mentionMGWP&&inserted?.waiting)stop('@MGWP 앱 선택을 확인하지 못해 전송하지 않았습니다. Gemini 연결된 앱을 확인하세요.');
    if(!inserted?.inserted)stop('Gemini 입력이 중단되었습니다. '+(inserted?.blocked||'입력창을 확인하세요.'));
    for(let n=0;n<25;n++){
      await pause(160,signal);
      await validate();
      const current=await modelState(signal);
      if(current?.active!==expected?.active||current?.effort!==expected?.effort||current?.selectedId!==expected?.selectedId)stop('전송 직전 모델이 바뀌었습니다. 초안을 확인하세요.');
      const previews=await evaluate(await selected(signal),attachmentState,false,signal);
      if(!previews?.ok||previews.previewsNow!==files.length||previews.loadingCount)stop('첨부 상태가 변경되어 전송하지 않았습니다.');
      const target=await selected(signal);
      // A missing CDP acknowledgement may mean the click already happened.
      // A positive "waiting" or "blocked" response means there was no click.
      let result;
      try{result=await evaluate(target,composer,{op:'send',...input},signal);}
      finally{
        if(!result?.waiting&&!result?.busy&&!result?.blocked){
          dispatched=true;
          onDispatch?.(result?.sent===true);
        }
      }
      if(result?.blocked)stop('Gemini 전송 중단 · '+result.blocked);
      if(result?.sent)break;
      if(dispatched)stop('전송 결과를 확인할 수 없습니다. 재전송하지 않았습니다.');
    }
    if(!dispatched)stop('전송 버튼을 확인할 수 없습니다. 질문은 전송하지 않았습니다.');
    // Hidden tabs suspend Gemini's reveal animation. Keep focus emulation
    // through the final read, including the wait for a stable response.
    trace?.('sent');
    return await waitForReply(marker,label,signal,notify,{workspace,ask,validate,onApproval,trace});
  }finally{
    if(!dispatched){
      // Cancellation also aborts the turn signal. Roll back on a separate,
      // bounded signal while the original tab is still bound to this turn.
      const cleanup=AbortSignal.timeout(2500);
      try{
        while(!cleanup.aborted){
          const target=await selected(cleanup);
          if(target.id!==page.id||target.url!==page.url)break;
          const result=await evaluate(target,composer,{op:'discard',...input},cleanup);
          if(!result?.waiting)break;
          await pause(100,cleanup);
        }
      }catch{/* A closed or navigated tab must never redirect cleanup. */}
    }
  }
}

async function waitForReply(marker,label,signal,notify,{workspace,ask,validate,onApproval,trace}){
  let deadline=Date.now()+240000;
  let previous='',changed=0,started=false,notified=false,phase='',since=0,recover=false,reported=false;
  const decisions=[];
  const reasons={marker:'전송한 질문 식별 실패',container:'답변 영역 없음',body:'답변 본문 없음',details:'승인 세부 정보 확인 중',
    submitted:'질문 표시 후 Gemini 답변 영역이 열리지 않음',empty:'답변 본문이 비어 있음',tool:'도구 화면에서 최종 답변 대기',approval:'Gemini 승인 대기',
    loading:'답변 로딩 중',generating:'답변 생성 중',connecting:'Gemini에서 MGWP 연결 대기',rendering:'화면 표시 미완료',settling:'본문 변경 중',
    moved:'대화 이동 중',recovered:'복구한 본문 확인 중'};
  while(Date.now()<deadline){
    await pause(450,signal);
    const live=await selected(signal,{},true);
    let state;
    try{state=await evaluate(live,composer,{op:'reply',marker,workspace,recover,decisions},signal);}
    catch(e){
      if(!chatOK(live.url)&&chatOK((await selected(signal,{},true)).url))continue;
      throw e;
    }
    const next=state?.blocked==='승인 요청'?'approval':state?.phase||
      (state?.busy?'generating':state?.rendering?'rendering':state?.moved?'moved':
        state?.recovered?'recovered':state?.raw?'settling':'body');
    if(next!==phase){
      phase=next;since=Date.now();previous='';
      trace?.('reply.'+phase);
    }
    if(!reported&&Date.now()-since>=30000&&['submitted','connecting','marker','rendering','tool'].includes(phase)){
      reported=true;
      notify?.('Gemini 대기 30초 경과 · '+reasons[phase]+'. 같은 탭에서 계속 확인합니다.');
    }
    if(!recover&&['body','empty'].includes(phase)&&Date.now()-since>=8000&&chatOK(live.url)){
      await validate();
      recover=true;
      trace?.('reply.rescan');
    }
    if(phase==='details')onApproval?.();
    if(state?.blocked==='승인 요청'){
      onApproval?.();
      if(state.approval&&ask&&chatOK(live.url)){
        const start=Date.now();
        const {details,token}=state.approval;
        const action=await ask({
          name:'mgwp_web_permission',kind:'tool',title:'Gemini · MGWP 도구 사용 요청',
          description:details,input:{details},
          actions:[{id:'allow',label:'Allow',behavior:'allow'},{id:'deny',label:'Deny',behavior:'deny'}]
        },{cancelOnDeny:false});
        if(!['allow','deny'].includes(action))stop('명시적인 선택을 확인하지 못해 Gemini에 전달하지 않았습니다.');
        await validate();
        const page=await selected(signal,{},true);
        if(page.id!==live.id||page.url!==live.url)stop('승인 대상 탭이 변경되었습니다.');
        const applied=await evaluate(page,composer,{op:'decision',marker,workspace,decisions,decision:{details,token,action}},signal);
        if(!applied?.clicked)stop('승인 요청이 바뀌었거나 이미 처리되어 선택을 전달하지 않았습니다.');
        decisions.push(applied.label);
        trace?.('web.'+action);
        deadline+=Date.now()-start;
        previous='';
        continue;
      }
      if(!notified){
        notified=true;
        const shown=await windowAction('show',signal).catch(()=>false);
        notify?.(shown?'Gemini에서 도구 승인을 기다립니다. 열린 화면에서 확인하세요.':'Gemini 도구 승인이 필요합니다. 전용 Chrome 탭을 확인하세요.');
      }
      previous='';
      continue;
    }
    notified=false;
    if(state?.blocked)stop('전용 Chrome 확인 필요 · '+state.blocked);
    if(state?.busy){started=true;previous='';continue;}
    if(!state?.raw){previous='';continue;}
    if(state.raw!==previous){previous=state.raw;changed=Date.now();continue;}
    if(Date.now()-changed<(state.done?850:started?2300:4000))continue;
    if(chatOK(live.url))confirmChat(live.url);
    trace?.('reply.complete');
    return {url:live.url,model:label,text:state.raw,code:state.code,markdown:state.markdown,recovered:state.recovered};
  }
  trace?.('timeout.'+phase);
  stop('Gemini 응답 대기 만료 · '+(reasons[phase]||'상태 확인 실패')+'. 전용 탭을 확인하세요. 재전송하지 않았습니다.');
}
