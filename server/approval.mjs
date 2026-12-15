import {pageSocket} from './config.mjs';
// Dedicated Chrome only. Poll for a visible decision without returning any page content.
// No button actions, simulated inputs or permission changes.
import {Notice} from './launcher.mjs';

export function approvalVisible(){
  if(location.origin!=='https://gemini.google.com'||!/^\/(?:u\/\d+\/)?app(?:\/[a-zA-Z0-9_-]{4,100})?\/?$/.test(location.pathname))return false;
  let allow=false,deny=false;
  for(const b of document.querySelectorAll('button,[role="button"]')){
    if(b.disabled||b.getAttribute('aria-disabled')==='true'||!b.getClientRects().length||getComputedStyle(b).visibility==='hidden')continue;
    for(const text of [b.innerText,b.getAttribute('aria-label')]){
      const label=(text||'').trim().replace(/\s+/g,' ');
      if(/^(allow(?: once| this time| for this chat)?|허용|이번만 허용|한 번 허용|이번 대화에서 허용)$/i.test(label))allow=true;
      if(/^(deny|decline|don['’]t allow|거부|거절|허용 안함|허용 안 함)$/i.test(label))deny=true;
    }
    if(allow&&deny)return true;
  }
  return false;
}
// A visible sign-in control is evidence only. Never click it or read account data.
export function signInVisible(){
  if(location.origin!=='https://gemini.google.com'||!/^\/(?:u\/\d+\/)?app(?:\/[a-zA-Z0-9_-]{4,100})?\/?$/.test(location.pathname)||document.readyState!=='complete')return false;
  const excluded='user-query,model-response,message-content,.markdown,[contenteditable],pre,code,[hidden],[inert],[aria-hidden="true"]';
  for(const el of document.querySelectorAll('a[href^="https://accounts.google.com/"],header button,[role="banner"] button,[role="dialog"] button,[data-test-id="sign-in-button"]')){
    if(el.closest(excluded)||el.disabled||el.getAttribute('aria-disabled')==='true'||!el.getClientRects().length)continue;
    const style=getComputedStyle(el);
    if(style.display==='none'||style.opacity==='0'||style.visibility!=='visible')continue;
    if([el.innerText,el.getAttribute('aria-label')].some(t=>/^(?:sign in|log in|sign in to (?:google|gemini)|로그인|Google 계정으로 로그인)$/i.test((t||'').trim())))return true;
  }
  return false;
}
export function windowCommand(page,action,signal,Socket=WebSocket){
  signal.throwIfAborted();
  if(!/^[a-f0-9]{32}$/i.test(page?.id)||!['check','signin','show','minimize'].includes(action))return Promise.resolve(false);
  return new Promise(resolve=>{
    const ws=new Socket(pageSocket+page.id);
    let done=false,seq=0,windowId;
    function finish(value){
      if(done)return;
      done=true;clearTimeout(timer);signal.removeEventListener('abort',stop);
      try{ws.close();}catch{}
      resolve(value);
    }
    const stop=()=>finish(false);
    const timer=setTimeout(stop,2200);
    signal.addEventListener('abort',stop,{once:true});
    const send=(method,params={})=>{
      if(signal.aborted||done)return stop();
      try{ws.send(JSON.stringify({id:++seq,method,params}));}catch{stop();}
    };
    ws.onclose=ws.onerror=stop;
    const check=action==='check'?approvalVisible:action==='signin'?signInVisible:null;
    ws.onopen=()=>check?
      send('Runtime.evaluate',{expression:'('+check.toString()+')()',returnByValue:true}):
      send('Browser.getWindowForTarget',{targetId:page.id});
    ws.onmessage=event=>{
      if(done||signal.aborted)return stop();
      let msg;
      try{msg=JSON.parse(event.data);}catch{return;}
      if(msg.id!==seq)return;
      if(msg.error||!msg.result)return stop();
      if(check)return finish(msg.result.result?.value===true);
      if(seq===1){
        windowId=msg.result.windowId;
        if(!Number.isInteger(windowId))return stop();
        const current=msg.result.bounds?.windowState;
        if(action==='show'&&current!=='minimized'){seq=2;return send('Page.bringToFront');}
        if(action==='minimize'&&current==='minimized')return finish(true);
        return send('Browser.setWindowBounds',{windowId,bounds:{windowState:action==='show'?'normal':'minimized'}});
      }
      if(seq===2&&action==='show')return send('Page.bringToFront');
      return finish(true);
    };
  });
}

// Pure read-only idle probe for safe tab cleanup. Performs no clicks/mutations and returns no page text.
export function tabIdleState(){
  if(location.origin!=='https://gemini.google.com'||!/^\/(?:u\/\d+\/)?app(?:\/[a-zA-Z0-9_-]{4,100})?\/?$/.test(location.pathname))return 'moved';
  if(document.querySelector?.('[data-paseo-relay]'))return 'busy';
  const all=selector=>document.querySelectorAll(selector)??[];
  const vis=e=>{
    if(!e?.getClientRects?.()?.length||e.closest?.('[hidden],[aria-hidden="true"],[inert]'))return false;
    const css=globalThis.getComputedStyle?.(e)??{};
    if(css.display==='none'||css.visibility==='hidden'||css.visibility==='collapse'||css.opacity==='0')return false;
    if(e.checkVisibility&&!e.checkVisibility({opacityProperty:true,visibilityProperty:true}))return false;
    const rect=e.getBoundingClientRect?.();
    return !rect||(rect.width>0&&rect.height>0);
  };
  let allow=false,deny=false,generating=false;
  for(const b of all('button,[role="button"]')){
    if(!vis(b)||b.disabled||b.getAttribute?.('aria-disabled')==='true')continue;
    const label=(b.getAttribute?.('aria-label')||b.title||b.innerText||'').trim().replace(/\s+/g,' ');
    if(/^(?:allow(?: once| this time| for this chat)?|허용|이번만 허용|한 번 허용|이번 대화에서 허용)$/i.test(label))allow=true;
    if(/^(?:deny|decline|don['’]t allow|거부|거절|허용 안 ?함)$/i.test(label))deny=true;
    if(/^(?:stop(?: response| generating(?: response)?| generation)?|응답 중지|생성 중지|답변 생성 중지|중지)(?:\s*\(esc\))?$/i.test(label)||b.getAttribute?.('data-test-id')==='stop-button')generating=true;
  }
  if(allow&&deny)return 'approval';
  if([...all('[role="dialog"][aria-modal="true"],dialog[open]')].some(vis))return 'dialog';
  if(generating)return 'generating';
  const outside='user-query,model-response,message-content,.markdown,pre,code,nav,aside,[role="navigation"],[role="search"],[role="dialog"],[role="menu"],[role="listbox"],[role="complementary"],.cdk-overlay-pane';
  const previews='uploader-file-preview, [data-test-id*="file-preview"], .file-preview-chip, file-preview, gem-media-attachment';
  for(const e of all(previews)){
    if(vis(e)&&!e.closest?.(outside))return 'draft';
  }
  const composer='input-area-v2,input-area,chat-input,[data-test-id="input-area"],[data-test-id="chat-input"],[data-testid="prompt-input"]';
  const selector='[contenteditable="true"],[contenteditable="plaintext-only"],[contenteditable=""]';
  const clean=e=>(e.innerText||'').replace(/[\u200b-\u200d\ufeff]/g,'').replace(/\s+/g,' ').trim();
  let ready=false;
  for(const e of all(selector)){
    if(!vis(e)||e.closest?.(outside)||e.matches?.('.ql-clipboard'))continue;
    const meta=[e.getAttribute?.('aria-label'),e.getAttribute?.('data-placeholder')].join(' ');
    if(/search|rename|title|검색|이름 바꾸기|제목/i.test(meta))continue;
    const isComposer=e.closest?.(composer)||e.closest?.('rich-textarea')||e.matches?.('.ql-editor')||
      (e.matches?.('[role="textbox"]')&&/prompt|ask gemini|ask anything|enter a message|message gemini|type a message|메시지|프롬프트|Gemini에게/i.test(meta));
    if(!isComposer)continue;
    if(clean(e))return 'draft';
    ready=true;
  }
  return ready?'safe':'unknown';
}

const IDLE_STATES=new Set(['safe','approval','dialog','generating','draft','busy','moved']);
export function inspectTabSafety(page,signal,Socket=WebSocket){
  return evaluateProbe(page,signal,Socket,tabIdleState,2200).then(value=>IDLE_STATES.has(value)?value:'unknown');
}

function evaluateProbe(page,signal,Socket,probe,timeout){
  signal.throwIfAborted();
  const id=page?.id;
  if(typeof id!=='string'||!/^[a-f0-9]{32}$/i.test(id))return Promise.resolve(null);
  return new Promise((resolve,reject)=>{
    let ws;
    try{ws=new Socket(pageSocket+id);}
    catch{return resolve(null);}
    let done=false;
    function finish(value,err){
      if(done)return;
      done=true;clearTimeout(timer);signal.removeEventListener('abort',onAbort);
      try{ws.close();}catch{}
      if(err)reject(err);else resolve(value);
    }
    const onAbort=()=>finish(null,signal.reason??new DOMException('The operation was aborted.','AbortError'));
    const failSafe=()=>finish(null);
    const timer=setTimeout(failSafe,timeout);
    signal.addEventListener('abort',onAbort,{once:true});
    if(signal.aborted)return onAbort();
    ws.onclose=ws.onerror=failSafe;
    ws.onopen=()=>{
      if(done||signal.aborted)return;
      try{ws.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression:'('+probe.toString()+')()',returnByValue:true}}));}
      catch{failSafe();}
    };
    ws.onmessage=event=>{
      if(done||signal.aborted)return;
      try{
        const msg=JSON.parse(event.data);
        if(msg.id===1)finish(msg.error||msg.result?.exceptionDetails?null:msg.result?.result?.value);
      }catch{failSafe();}
    };
  });
}

export async function guardDecision(action,signal){
  if(await action('check',signal)){
    await action('show',signal);
    throw new Notice('앞선 Gemini 승인 카드가 남아 있습니다. 새 요청을 보내지 않았습니다. '+ '전용 Chrome에서 직접 허용하거나 거절하세요.');
  }
}
