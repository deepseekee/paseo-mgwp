import {pageSocket,dataDir} from './config.mjs';
import {readFileSync,writeFileSync,mkdirSync,renameSync,unlinkSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {Notice,catalogBrowser,pages,chatOK} from './launcher.mjs';
import {selected,homeOK,accountPrefix} from './routes.mjs';
import {oneCall,backgroundTab,closeBackgroundTab} from './transport.mjs';
import {inspectTabSafety,tabIdleState} from './approval.mjs';

const stop=message=>{throw new Notice(message);};
// A new CDP target advertises the requested URL before its document commits.
export async function waitForDocument(page,signal){
  if(!/^[a-f0-9]{32}$/i.test(page?.id)||!(homeOK(page.url)||chatOK(page.url)))stop('Gemini 탭을 확인하세요.');
  for(let i=0;i<60;i++){
    const {result}=await oneCall(pageSocket+page.id,'Runtime.evaluate',{
      expression:'location.href==='+JSON.stringify(page.url)+' ? document.readyState!=="loading" : location.href==="about:blank" ? false : null',
      returnByValue:true},signal);
    if(result?.value===true)return;
    if(result?.value!==false)stop('Gemini 탭의 주소가 바뀌었습니다. 로그인을 확인하세요.');
    await sleep(120,undefined,{signal});
  }
  stop('Gemini 페이지 로딩 시간을 초과했습니다.');
}
export async function evaluate(page,fn,args,signal){
  if(!/^[a-f0-9]{32}$/i.test(page?.id)||!(homeOK(page.url)||chatOK(page.url)))stop('Gemini 탭을 확인하세요.');
  const expression='('+fn.toString()+')('+JSON.stringify(page.url)+','+JSON.stringify(args)+')';
  const data=await oneCall(pageSocket+page.id,'Runtime.evaluate',
    {expression,returnByValue:true,awaitPromise:true},signal);
  if(data.exceptionDetails||!data.result||data.result.value?.moved)stop('Gemini 탭이 변경되었거나 화면을 읽지 못했습니다.');
  return data.result.value;
}

// Runs inside the dedicated tab. Only look in the picker and its own overlay.
function picker(url,{op,key}){
  if(location.href!==url)return {moved:true};
  const visible=e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden'&&
    !e.closest('user-query,model-response,message-content,.markdown,nav,[contenteditable],[role=dialog],[inert],[aria-hidden=true]');
  const find=(root,selector)=>Array.from(root.querySelectorAll(selector)).filter(visible);
  const clean=v=>String(v||'').replace(/[\u200b-\u200f\ufeff]/g,'').replace(/\s+/g,' ').trim().slice(0,96);
  const controls=find(document,'button,[role=button]').filter(e=>!e.closest('[role=menu],.cdk-overlay-pane')&&
    (e.closest('[data-test-id="bard-mode-menu-button"],bard-mode-switcher,model-switcher,[data-test-id*="mode-switcher"],[data-test-id*="model-picker"]')||
      /^(?:open (?:mode|model) picker|모델 선택|모드 선택)/i.test(e.getAttribute('aria-label')||'')));
  const primary=controls.filter(e=>e.closest('[data-test-id="bard-mode-menu-button"]'));
  const buttons=primary.length===1?primary:controls;
  if(op==='diagnose')return !buttons.length?'button_missing':buttons.length>1?'button_multiple':
    buttons[0].disabled?'button_disabled':'menu_missing';
  if(buttons.length!==1||buttons[0].disabled)return null;
  const button=buttons[0],wrap=button.closest('[data-test-id="bard-mode-menu-button"]')||button;
  const active=clean(wrap.querySelector('.picker-primary-text')?.textContent||button.innerText||button.getAttribute('aria-label'))
    .replace(/^open (?:mode|model) picker[, ]*(?:currently)?\s*/i,'');
  const effort=clean(wrap.querySelector('.picker-secondary-text')?.textContent);
  if(op==='state')return {active,effort,selectedId:clean(button.getAttribute('data-mode-id')||button.getAttribute('data-model-id'))};
  const linked=document.getElementById(button.getAttribute('aria-controls')||'');
  const panes=find(document,'.cdk-overlay-pane,[role="menu"],[role="listbox"]').filter(p=>p.querySelector('[data-mode-id],[data-model-id],gem-menu-item,[role=menuitemradio],[role=option]'));
  const roots=panes.filter(el=>!panes.some(p=>p!==el&&p.contains(el)));
  const preferred=roots.filter(p=>p.querySelector('[data-mode-id],[data-model-id]'));
  const root=linked&&visible(linked)?linked:preferred.length===1?preferred[0]:roots.length===1?roots[0]:null;
  const expanded=button.getAttribute('aria-expanded')==='true'||!!root;
  if(op==='open'){
    if(!expanded)button.click();
    return true;
  }
  if(op==='close'){
    if(expanded)button.click();
    return true;
  }
  if(!root&&op!=='levels'&&op!=='effort')return null;
  const locked=e=>e.closest('[disabled],[aria-disabled=true],[data-locked=true]')||
    e.matches('[data-mode-id*="upsell" i],[data-test-id*="upsell" i]')||
    e.querySelector('[data-icon-name=lock],[data-mat-icon-name=lock],[fonticon=lock],[data-test-id*="upsell" i],[data-locked=true]')||
    /\b(upgrade|subscribe|unlock|locked|unavailable)\b|업그레이드|구독|잠금|사용 불가|🔒/i.test(e.innerText);
  const label=e=>clean(e.querySelector('.label,.model-name,[data-test-id*="model-name"],.mat-mdc-menu-item-text')?.textContent||
    e.innerText?.split('\n').map(clean).find(v=>v&&!/^(check|done|keyboard_arrow_right)$/i.test(v))||e.getAttribute('aria-label'));
  const chosen=e=>e.matches('[aria-checked=true],[aria-selected=true],[data-selected=true],.selected')||
    !!e.querySelector('[aria-checked=true],[aria-selected=true],[data-icon-name=check],.checkmark:not([hidden])');
  const native=root?find(root,'[data-mode-id],[data-model-id]'):[];
  const items=!root?[]:native.length?native:find(root,'[role=menuitemradio],[role=option],gem-menu-item[value]').filter(e=>
    !e.closest('[value=thinking_level]')&&!e.hasAttribute('aria-haspopup')&&!/^(low|medium|high|settings|help|manage|upgrade)$/i.test(e.getAttribute('value')||''));
  const rows=items.filter(e=>!locked(e)).map(el=>({
    el,label:label(el),selected:chosen(el),
    key:clean(el.getAttribute('data-mode-id')||el.getAttribute('data-model-id')||el.getAttribute('value')||label(el))
  })).filter(row=>row.label&&row.key);
  if(op==='list')return rows.map(({el,key,label,selected})=>{
    const sub=clean(el.querySelector('.sublabel')?.textContent);
    // Gemini also uses task descriptions as the primary text and the model as a subtitle.
    if(/^(?:Gemini\s+)?\d+(?:\.\d+)*\s+[\p{L}][\p{L}\d .+-]{0,48}$/iu.test(sub))
      return {key,label:/^Gemini/i.test(sub)?sub:'Gemini '+sub,title:label,selected};
    return {key,label,selected};
  });
  const options=!root?[]:find(root,'[value="thinking_level"],[data-test-id*="thinking-level"],gem-menu-item,[role=menuitem]').filter(e=>
    e.getAttribute('value')==='thinking_level'||/^(thinking level|사고 수준|생각 수준)/i.test(label(e)));
  const levels=root?find(root,'gem-menu-item,[role=radio],[role=menuitemradio],mat-button-toggle button')
    .filter(e=>!e.closest('[data-mode-id],[data-model-id]')&&!locked(e)).map(el=>({
      el,label:label(el),key:clean(el.getAttribute('value')||label(el)).toLowerCase().split(/\s+/)[0],selected:chosen(el)
    })).filter(row=>row.label&&(/^(low|medium|high|낮음|중간|높음)$/.test(row.key)||row.el.closest('[value=thinking_level] [role=group]'))):[];
  if(op==='levels'){
    if(!levels.length&&options.length===1){
      if(!options[0].matches('.active,[aria-expanded=true]'))options[0].click();
      return null;
    }
    return levels.map(({key,label,selected})=>({key,label,selected}));
  }
  const matches=(op==='pick'?rows:levels).filter(row=>row.key===key);
  if(matches.length!==1)return false;
  if(!matches[0].selected)matches[0].el.click();
  return true;
}

const slug=s=>s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
const idOf=s=>'web-'+Buffer.from(s).toString('base64url');
const standard={id:'default',label:'웹 기본값'};
let current={id:'web',label:'Gemini · 웹 현재 모델',thinkingOptions:[standard],defaultThinkingOptionId:'default'};
let cache=[],updated=0,probe;
const levelsByKey=new Map();
const cacheFile=join(dataDir,'web-models.json');
let lastWritten='';
function persist(rows){
  if(!cacheFile)return;
  const text=JSON.stringify(rows.map(({key,label,selected})=>({key,label,selected,...levelsByKey.get(key)})));
  if(text===lastWritten)return;
  const tmp=cacheFile+'.'+randomUUID()+'.tmp';
  try{
    mkdirSync(dirname(cacheFile),{recursive:true});
    writeFileSync(tmp,text,{flag:'wx',mode:0o600});
    renameSync(tmp,cacheFile);
    lastWritten=text;
  }catch{try{unlinkSync(tmp);}catch{}}
}
// This is display data only. Never use cached entries to select a model without a live match.
function loadCache(){
  const valid=v=>typeof v==='string'&&v.trim()&&v.length<=96&&!/[\p{Cc}\p{Cf}]/u.test(v);
  try{
    const rows=JSON.parse(readFileSync(cacheFile,'utf8'));
    if(!Array.isArray(rows)||rows.length>64||!rows.every(r=>valid(r.key)&&valid(r.label)&&
      (r.levels===undefined||Array.isArray(r.levels)&&r.levels.length<24&&r.levels.every(l=>valid(l.id)&&valid(l.label)))))return;
    for(const row of rows)if(row.levels&&(row.levels.length||row.checked))
      levelsByKey.set(row.key,{levels:row.levels.map(({id,label})=>({id,label})),checked:row.checked});
    save(rows,false);
  }catch{}
}
loadCache();
export function models(){return [current,...cache];}
export function resolveModel(id){
  if(!id||id==='web')return current;
  const exact=cache.find(m=>m.id===id);
  if(exact)return exact;
  const hits=cache.filter(m=>m.aliases?.includes(id));
  return hits.length===1?hits[0]:null;
}
function alias(label){
  return slug(label.replace(/^gemini\s*[\d.]*\s*/i,'').replace(/\s*\(beta\)$/i,''));
}
function save(rows,live=true){
  if(!rows.length)return;
  cache=rows.map(({key,label})=>{
    const nick=alias(label),legacy=idOf(key);
    const id=/^[a-z0-9]+$/.test(nick)&&nick!=='web'&&rows.filter(r=>alias(r.label)===nick).length===1?nick:legacy;
    const {levels=[],checked}=levelsByKey.get(key)||{};
    const fallback=levels.find(l=>l.id===checked)?.id;
    const thinkingOptions=fallback?levels:[levelsByKey.has(key)&&!levels.length?{id:'default',label:'자동'}:standard,...levels];
    return {id,label,aliases:id===legacy?[]:[legacy],thinkingOptions,defaultThinkingOptionId:fallback||'default'};
  });
  const index=rows.findIndex(r=>r.selected);
  const active=cache[index];
  if(active){
    const {thinkingOptions,defaultThinkingOptionId}=active;
    const follow=thinkingOptions.find(o=>o.id===defaultThinkingOptionId);
    current={id:'web',label:active.label+' · 웹 선택',defaultThinkingOptionId:'default',
      thinkingOptions:defaultThinkingOptionId==='default'?thinkingOptions:[{id:'default',label:follow.label+' · 웹 선택'},...thinkingOptions]};
  }
  if(live){updated=Date.now();persist(rows);}
}
function matches(state,row){
  if(!state?.active)return false;
  if(state.selectedId)return state.selectedId===row.key;
  return [state.active,state.active.replace(/\s+(?:low|medium|high|낮음|중간|높음)$/i,'')].some(v=>
    slug(v)===slug(row.label)||row.title&&slug(v)===slug(row.title)||
    !!alias(v)&&alias(v)===alias(row.label)&&!(/\d/.test(v)&&/\d/.test(row.label)));
}
async function menu(call,signal,readLevels=false,report,resetFocus){
  let rows,opened=false;
  for(let i=0;i<(report?36:18);i++){
    if(await call('open')){opened=true;break;}
    if(i===0)report?.('button_wait');
    if(i===6&&resetFocus){
      report?.('focus_reset');
      await resetFocus();
    }
    await sleep(180,undefined,{signal});
  }
  if(!opened){
    if(report)report(await call('diagnose'));
    return [];
  }
  let reason='menu_missing';
  for(let i=0;i<22;i++){
    await sleep(100,undefined,{signal});
    rows=await call('list');
    if(rows?.length){
      reason=await checkSelection(rows,call);
      if(!reason)break;
      continue;
    }
    reason=rows?'menu_empty':'menu_missing';
    // A background tab can report aria-expanded=true with no mounted overlay.
    if(i%5===4){
      await call('close');
      await sleep(150,undefined,{signal});
      await call('open');
    }
  }
  if(reason){report?.(reason);return [];}
  const active=rows.filter(r=>r.selected);
  if(readLevels){
    let levels;
    for(let i=0;i<8;i++){
      levels=await call('levels');
      if(levels)break;
      await sleep(145,undefined,{signal});
    }
    if(!levels||new Set(levels.map(l=>l.key)).size!==levels.length||levels.filter(l=>l.selected).length>1)
      stop('Gemini의 사고 수준 메뉴를 확인하지 못했습니다.');
    levelsByKey.set(active[0].key,{levels:levels.map(l=>({id:l.key,label:l.label})),
      checked:levels.find(l=>l.selected)?.key||(!levels.length?'default':null)});
  }
  return rows;
}
async function checkSelection(rows,call){
  if(new Set(rows.map(r=>r.key)).size!==rows.length)return 'duplicate_keys';
  const checked=rows.filter(r=>r.selected);
  if(checked.length>1)return 'multiple_selected';
  const state=await call('state');
  const matching=rows.filter(r=>matches(state,r));
  if(checked.length===1){
    if(state?.selectedId&&state.selectedId!==checked[0].key)return 'selection_conflict';
    return matching.length===1&&matching[0]!==checked[0]?'selection_conflict':null;
  }
  if(matching.length!==1)return 'selection_unknown';
  matching[0].selected=true;
  return null;
}
async function switchInMenu(call,key,signal){
  if(!await call('pick',key))stop('모델 항목을 선택하지 못했습니다.');
  await sleep(440,undefined,{signal});
  const rows=await menu(call,signal,true);
  if(!rows.some(r=>r.key===key&&r.selected))stop('Gemini에서 모델 변경을 확인할 수 없습니다.');
  return rows;
}
async function setLevel(call,rows,key,level,signal){
  const info=levelsByKey.get(key);
  if(!info?.levels.some(l=>l.id===level))stop('선택한 사고 수준을 사용할 수 없습니다. 모델 메뉴를 다시 확인하세요.');
  if(info.checked!==level){
    if(!await call('effort',level))stop('사고 수준을 변경하지 못했습니다.');
    await sleep(400,undefined,{signal});
    rows=await menu(call,signal,true);
  }
  // Low can be checked in the submenu while the composer shows no secondary text.
  if(!rows.some(r=>r.selected&&r.key===key)||levelsByKey.get(key)?.checked!==level)
    stop('Gemini에서 선택한 사고 수준을 확인하지 못해 전송하지 않았습니다.');
  return rows;
}

// Only inspect other models in the disposable tab. Restore even when Paseo cancels the query.
async function scanLevels(page,rows,signal,force){
  const original=rows.find(r=>r.selected);
  const missing=rows.filter(r=>!r.selected&&(force||!levelsByKey.has(r.key)));
  if(!original||!missing.length)return;
  const level=levelsByKey.get(original.key)?.checked;
  const call=(op,key)=>evaluate(page,picker,{op,key},signal);
  try{
    for(const row of missing)await switchInMenu(call,row.key,signal);
  }finally{
    const cleanup=AbortSignal.timeout(8000);
    const restore=(op,key)=>evaluate(page,picker,{op,key},cleanup);
    let live=await menu(restore,cleanup,true);
    if(!live.some(r=>r.selected&&r.key===original.key))live=await switchInMenu(restore,original.key,cleanup);
    if(level&&level!=='default')await setLevel(restore,live,original.key,level,cleanup);
    await restore('close');
  }
}

// Only the disposable target created for this query can be closed.
export async function discover(signal,force=false){
  if(!force&&cache.length&&!cache.some(m=>m.thinkingOptions.includes(standard))&&Date.now()-updated<180000)return models();
  if(probe)return probe;
  probe=(async()=>{
    const browser=await catalogBrowser(signal);
    if(!browser?.mode){if(force)stop('전용 Chrome을 먼저 열어 주세요.');return models();}
    const tabs=await pages(signal);
    const accounts=new Set(tabs.map(t=>accountPrefix(t.url)));
    if(accounts.size>1){if(force)stop('전용 Chrome에서 사용할 Google 계정 하나만 남겨 주세요.');return models();}
    const url='https://gemini.google.com'+(accounts.values().next().value||'')+'/app';
    const id=await backgroundTab(url,signal,browser);
    let page;
    try{
      for(let i=0;i<20;i++){
        page=(await pages(signal))?.find(p=>p.id===id&&homeOK(p.url));
        if(page)break;
        await sleep(100,undefined,{signal});
      }
      if(!page){if(force)stop('전용 Chrome에서 Gemini 로그인을 확인하세요.');return models();}
      await waitForDocument(page,signal);
      const call=(op,key)=>evaluate(page,picker,{op,key},signal);
      const rows=await menu(call,signal,true);
      if(rows.length){
        await scanLevels(page,rows,signal,force);
        save(rows);
      }
      if(force&&!rows.length)stop('모델 목록을 읽지 못했습니다. 전용 Chrome의 로그인과 모델 메뉴를 확인하세요.');
      return models();
    }finally{
      const cleanup=AbortSignal.timeout(2500);
      try{
        const p=(await pages(cleanup))?.find(t=>t.id===id&&homeOK(t.url));
        if(p&&await inspectTabSafety(p,cleanup)==='safe')await closeBackgroundTab(id,cleanup,browser);
      }catch{}
    }
  })().finally(()=>{probe=null;});
  return probe;
}

export async function modelState(signal){
  return evaluate(await selected(signal),picker,{op:'state'},signal);
}
// Check the exact URL and the empty composer in the same browser task as reload.
async function reloadIdleChat(signal,trace,ready){
  const page=await selected(signal);
  if(!chatOK(page.url))return false;
  const expression='(()=>{if(location.href!=='+JSON.stringify(page.url)+
    '||('+tabIdleState.toString()+')()!=="safe")return null;'+
    'const before=performance.timeOrigin;location.reload();return before;})()';
  const {result}=await oneCall(pageSocket+page.id,'Runtime.evaluate',{expression,returnByValue:true},signal);
  if(!Number.isFinite(result?.value))return false;
  trace?.('model.reload');
  for(let i=0;i<60;i++){
    await sleep(200,undefined,{signal});
    const current=await selected(signal);
    if(current.id!==page.id||current.url!==page.url)stop('대화 탭이 변경되어 전송하지 않았습니다.');
    const {result:next}=await oneCall(pageSocket+page.id,'Runtime.evaluate',{
      expression:'location.href==='+JSON.stringify(page.url)+'&&performance.timeOrigin!=='+result.value+
        '&&document.readyState!=="loading"',returnByValue:true},signal);
    if(next?.value===true){await ready();return true;}
  }
  stop('모델 메뉴 복구 중 대화 탭을 다시 불러오지 못해 전송하지 않았습니다.');
}
const menuErrors={
  button_missing:'모델 선택 버튼이 보이지 않습니다.',button_multiple:'모델 선택 버튼이 여러 개입니다.',
  button_disabled:'모델 선택 버튼이 비활성 상태입니다.',menu_missing:'모델 메뉴가 열리지 않았습니다.',
  menu_empty:'선택 가능한 모델이 없습니다.',duplicate_keys:'모델 항목이 중복되었습니다.',
  multiple_selected:'모델 선택 표시가 여러 개입니다.',selection_unknown:'선택된 모델을 식별할 수 없습니다.',
  selection_conflict:'모델 버튼과 메뉴의 선택 표시가 다릅니다.'
};
export async function readTurnMenu(call,signal,trace,reload,resetFocus){
  let reason;
  const report=code=>{reason=code;trace?.('model.'+code);};
  for(let attempt=0;attempt<3;attempt++){
    signal.throwIfAborted();
    const rows=await menu(call,signal,true,report,resetFocus);
    if(rows.length){
      trace?.(attempt?'model.recovered':'model.ready');
      return rows;
    }
    if(attempt===2)break;
    await call('close');
    if(!attempt){
      trace?.('model.retry');
      await sleep(450,undefined,{signal});
    }else if(!reload||!await reload()){
      trace?.('model.reload_skipped');
      break;
    }
  }
  trace?.('model.failed');
  stop((menuErrors[reason]||'Gemini의 현재 모델을 확인하지 못했습니다.')+
    ' 전용 Chrome의 해당 대화에서 모델 메뉴를 확인해 주세요. 메시지는 전송하지 않았습니다.');
}
export async function chooseModel(id,level,signal,{trace,ready,resetFocus}={}){
  const call=async(op,key)=>evaluate(await selected(signal),picker,{op,key},signal);
  const explicit=level&&level!=='default';
  let wanted,levelLabel;
  try{
    let rows=await readTurnMenu(call,signal,trace,ready&&(()=>reloadIdleChat(signal,trace,ready)),resetFocus);
    save(rows);
    const target=resolveModel(id);
    wanted=!id||id==='web'?rows.find(r=>r.selected):rows[cache.indexOf(target)];
    if(!wanted)stop('선택한 모델이 현재 Gemini 메뉴에 없습니다. !mgwp models 로 새로고침하고 다시 선택하세요.');
    if(!wanted.selected)rows=await switchInMenu(call,wanted.key,signal);
    if(explicit)rows=await setLevel(call,rows,wanted.key,level,signal);
    const info=levelsByKey.get(wanted.key);
    save(rows);
    levelLabel=info?.levels.find(l=>l.id===info.checked)?.label;
  }finally{await call('close').catch(()=>{});}
  for(let i=0;i<10;i++){
    await sleep(160,undefined,{signal});
    const state=await call('state');
    if(matches(state,wanted)&&(!state.effort||!levelLabel||slug(state.effort)===slug(levelLabel)))
      return wanted.label+(levelLabel?' · '+levelLabel:'');
  }
  stop('Gemini 화면에서 선택한 모델 또는 사고 수준을 확인할 수 없어 전송하지 않았습니다.');
}
