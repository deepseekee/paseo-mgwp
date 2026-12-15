import {cdpPort} from './config.mjs';
// One turn, one managed target. Only a confirmed approval can foreground a window.
import {backgroundTab,closeBackgroundTab} from './transport.mjs';
import {inspectTabSafety} from './approval.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {setTimeout as sleep} from 'node:timers/promises';
import {Notice,chatOK,instance,pages} from './launcher.mjs';
const local=new AsyncLocalStorage();
const remembered=new Map();
const managed=new Map();
const inUse=new Map();
function acquire(id){
  if(!id)return;
  inUse.set(id,(inUse.get(id)||0)+1);
}
function release(id){
  if(!id)return;
  const n=(inUse.get(id)||0)-1;
  if(n>0)inUse.set(id,n);else inUse.delete(id);
}
export const isTabInUse=id=>!!id&&inUse.has(id);
function touchManaged(browser,id,url,now=Date.now,created=false){
  if(!browser?.address||!validId(id)||!supported(url))return;
  const key=browser.address+'|'+id,prev=managed.get(key),ts=now();
  if(prev)managed.delete(key);
  else if(managed.size>=250)managed.delete(managed.keys().next().value);
  managed.set(key,{address:browser.address,id,url,account:accountPrefix(url),lastUsed:ts,createdAt:prev?.createdAt??ts,created:prev?.created??created});
}
function forgetTab(browserAddress,id){
  if(!browserAddress||!id)return;
  managed.delete(browserAddress+'|'+id);
  const prefix=browserAddress+'|';
  for(const [k,v] of remembered){
    if(k.startsWith(prefix)&&v===id)remembered.delete(k);
  }
}
export function managedSnapshot(browserAddress){
  const out=new Map();
  if(!browserAddress)return out;
  const prefix=browserAddress+'|';
  for(const [k,v] of managed){
    if(k.startsWith(prefix))out.set(v.id,{...v});
  }
  return out;
}
function record(r){
  if(!r.id||!chatOK(r.url))return;
  const key=r.browser.address+'|'+r.url;
  if(remembered.has(key))remembered.delete(key);
  else if(remembered.size>=250)remembered.delete(remembered.keys().next().value);
  remembered.set(key,r.id);
}
const home='https://gemini.google.com/app';
export function accountPrefix(u){
  try{
    const p=new URL(u);
    if(p.origin!=='https://gemini.google.com')return null;
    const m=p.pathname.match(/^(\/u\/\d+)?\/app(?:\/|$)/);
    return m?(m[1]||''):null;
  }catch{return null;}
}
function homeFor(list){
  const prefixes=new Set();
  for(const p of list){
    const prefix=accountPrefix(p?.url);
    if(prefix!==null)prefixes.add(prefix);
  }
  return prefixes.size===1?
    {url:'https://gemini.google.com'+[...prefixes][0]+'/app',prefix:[...prefixes][0]}:
    {url:home,prefix:null};
}
export const homeOK=u=>typeof u==='string'&&/^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app\/?$/.test(u);
const validId=s=>typeof s==='string'&&/^[a-f0-9]{32}$/i.test(s);
const stop=m=>{throw new Notice(m);};
const supported=u=>homeOK(u)||chatOK(u);
const active=()=>local.getStore();
export const currentRoute=active;
export async function scopedTurn(run){
  const route={};
  return local.run(route,async()=>{
    try{return await run();}
    finally{
      route.ended=true;
      if(route.id)release(route.id);
    }
  });
}
function sameBrowser(x,y){
  return !!x&&!!y&&['standby','visible','headless'].includes(x.mode)&&x.address===y.address&&x.mode===y.mode;
}
export async function selected(signal,io={},afterReady=false){
  const r=active();
  if(!r?.id||r.ended)stop('현재 요청에 배정한 탭이 없습니다.');
  const {read=pages,who=instance,now=Date.now}=io;
  signal.throwIfAborted();
  if(!sameBrowser(r.browser,await who(signal)))stop('전용 Chrome 연결이 바뀌었습니다. 다른 창으로 전송하지 않았습니다.');
  const page=(await read(signal))?.find(p=>p.id===r.id);
  signal.throwIfAborted();
  if(afterReady&&homeOK(r.url)&&chatOK(page?.url)){
    if(r.account!=null&&accountPrefix(page.url)!==r.account)stop('새 대화의 계정이 변경되었습니다.');
    if(r.next&&r.next!==page.url)stop('새 대화가 변경되었습니다.');
    r.next=page.url;
  }
  if(!page||!supported(page.url)||(page.url!==r.url&&!(afterReady&&r.next===page.url)))stop('작업 탭이 닫혔거나 대화가 변경됐습니다. 다른 탭으로 재전송하지 않습니다.');
  touchManaged(r.browser,r.id,page.url,now);
  return page;
}
export async function bindTab(url,launched,signal,io={}){
  const {read=pages,who=instance,open=backgroundTab,pause=sleep,now=Date.now}=io;
  const r=active(),browser=await who(signal);
  if(!r||r.ended||!sameBrowser(browser,browser)||url&&!chatOK(url))stop('전용 작업 탭을 배정할 수 없습니다.');
  const before=(await read(signal))?.slice();
  if(!before)stop('전용 Chrome 연결을 확인하세요.');
  const inferred=url?{url,prefix:accountPrefix(url)}:homeFor(before);
  if(!url&&inferred.prefix===null&&before.length)stop('여러 Google 계정이 열려 있습니다. 전용 Chrome에 사용할 계정 하나만 남겨 주세요.');
  const expected=inferred.url;
  const preliminaryMatches=before.filter(p=>validId(p.id)&&(url?p.url===url:homeOK(p.url)));
  // Never borrow an unrelated empty composer. Open our own on ambiguous duplicates or mixed accounts.
  const k=url?browser.address+'|'+url:null;
  const prior=k&&preliminaryMatches.find(p=>p.id===remembered.get(k));
  if(prior){remembered.delete(k);remembered.set(k,prior.id);}
  const reuse=prior||(preliminaryMatches.length===1&&(url||(launched&&inferred.prefix!==null))?preliminaryMatches[0]:null);
  const lockedAccount=reuse?accountPrefix(reuse.url):inferred.prefix;
  const matchUrl=u=>url?u===url:(homeOK(u)&&(lockedAccount===null||accountPrefix(u)===lockedAccount));
  signal.throwIfAborted();
  const id=reuse?reuse.id:await open(expected,signal,browser);
  if(!validId(id)||(!reuse&&before.some(p=>p.id===id)))stop('독립 작업 탭 배정에 실패했습니다.');
  if(r.id!==id){if(r.id)release(r.id);acquire(id);delete r.next;}
  Object.assign(r,{browser,url:reuse?reuse.url:expected,id,created:!reuse,account:lockedAccount});
  touchManaged(browser,id,r.url,now,!reuse);
  for(let i=0;i<30;i++){
    signal.throwIfAborted();
    if(!sameBrowser(browser,await who(signal)))stop('전용 Chrome이 다시 시작됐습니다. 전송하지 않았습니다.');
    const p=(await read(signal))?.find(x=>x.id===id);
    if(p&&matchUrl(p.url)){r.url=p.url;r.account=accountPrefix(p.url);touchManaged(browser,id,p.url,now);record(r);return !reuse;}
    if(p&&homeOK(p.url)&&lockedAccount!==null&&accountPrefix(p.url)!==lockedAccount)stop('배정한 탭의 계정이 변경되었습니다.');
    if(p&&chatOK(p.url)&&p.url!==expected)stop('배정한 탭이 다른 대화로 이동했습니다.');
    await pause(350,undefined,{signal});
  }
  stop('작업 탭을 준비하지 못했습니다. 전용 Chrome의 로그인 상태를 확인하세요.');
}
// Only a confirmed send may advance the initial tab to its newly assigned conversation.
export function confirmChat(url,now=Date.now){
  const r=active();
  if(!r?.id)return;
  if(!chatOK(url)||(r.account!=null&&accountPrefix(url)!==r.account)||r.next&&r.next!==url||!homeOK(r.url)&&r.url!==url)stop('잘못된 대화 전환을 중단했습니다.');
  r.url=url;touchManaged(r.browser,r.id,url,now);record(r);
}
export async function cleanupIdleTabs(signal,opts={}){
  signal.throwIfAborted();
  const {manual=false,keep=manual?1:3,maxClose=manual?50:5,protectedUrls=new Set(),io={}}=opts;
  const {who=instance,read=pages,close=closeBackgroundTab,check=inspectTabSafety,now=Date.now}=io;
  const browser=await who(signal);
  signal.throwIfAborted();
  if(!browser)return {status:'off',closed:0,kept:0,skipped:[]};
  if(!['standby','visible','headless'].includes(browser.mode)){
    if(manual)stop(cdpPort+' 포트를 다른 프로그램이 사용 중입니다. 탭을 정리하지 않았습니다.');
    return {status:'unmanaged',closed:0,kept:0,skipped:[]};
  }
  const raw=await read(signal);
  signal.throwIfAborted();
  if(!Array.isArray(raw))return {status:'off',closed:0,kept:0,skipped:[]};
  const geminiPages=raw.filter(p=>validId(p?.id)&&supported(p?.url));
  const liveIds=new Set(geminiPages.map(p=>p.id));
  const addrPrefix=browser.address+'|';
  for(const [k,v] of managed){
    if(k.startsWith(addrPrefix)&&!liveIds.has(v.id))managed.delete(k);
  }
  const minKeep=Math.max(1,keep);
  if(geminiPages.length<=minKeep)return {status:'ok',closed:0,kept:geminiPages.length,skipped:[]};
  const protectedSet=protectedUrls instanceof Set?protectedUrls:new Set(protectedUrls||[]);
  const protectedTabIds=new Set();
  for(const p of geminiPages){
    if(isTabInUse(p.id))protectedTabIds.add(p.id);
  }
  if(manual){
    for(const u of protectedSet){
      const matches=geminiPages.filter(p=>p.url===u);
      if(!matches.length)continue;
      const remId=remembered.get(addrPrefix+u);
      const picked=matches.find(p=>p.id===remId)||matches.reduce((best,cur)=>{
        const bt=managed.get(addrPrefix+best.id)?.lastUsed??0;
        const ct=managed.get(addrPrefix+cur.id)?.lastUsed??0;
        return ct>=bt?cur:best;
      });
      if(picked)protectedTabIds.add(picked.id);
    }
  }else{
    for(const p of geminiPages){
      if(protectedSet.has(p.url))protectedTabIds.add(p.id);
    }
  }
  const lastUsedOf=p=>managed.get(addrPrefix+p.id)?.lastUsed??0;
  const ordered=[...geminiPages].sort((a,b)=>{
    const pa=protectedTabIds.has(a.id)?1:0,pb=protectedTabIds.has(b.id)?1:0;
    if(pa!==pb)return pb-pa;
    return lastUsedOf(b)-lastUsedOf(a);
  });
  const reservedIds=new Set(ordered.slice(0,minKeep).map(p=>p.id));
  // Only the dedicated headless instance has no user-opened browser window.
  // Its tabs can outlive the plugin process and its in-memory ownership map.
  const headless=browser.mode==='headless';
  const idleMs=opts.idleMs??(headless?0:30*60*1000);
  const currentTime=now();
  const candidates=geminiPages.filter(p=>{
    if(protectedTabIds.has(p.id)||reservedIds.has(p.id))return false;
    const entry=managed.get(addrPrefix+p.id);
    if(!headless&&(!entry?.created||entry.url!==p.url))return false;
    return manual||currentTime-lastUsedOf(p)>=idleMs;
  }).sort((a,b)=>lastUsedOf(a)-lastUsedOf(b));
  let closed=0,remaining=geminiPages.length;
  const skipped=[],closedIds=new Set();
  for(const p of candidates){
    if(closed>=maxClose||remaining<=minKeep)break;
    signal.throwIfAborted();
    if(!sameBrowser(browser,await who(signal)))break;
    const beforeCheck=managed.get(addrPrefix+p.id);
    if(isTabInUse(p.id)||beforeCheck?.lastUsed>currentTime){skipped.push({id:p.id,reason:'in-use'});continue;}
    let safety='unknown';
    try{safety=await check(p,signal);}
    catch(e){if(signal.aborted)throw e;safety='unknown';}
    signal.throwIfAborted();
    if(safety!=='safe'){skipped.push({id:p.id,reason:safety});continue;}
    const fresh=await read(signal);
    signal.throwIfAborted();
    const freshGemini=Array.isArray(fresh)?fresh.filter(x=>validId(x?.id)&&supported(x?.url)&&!closedIds.has(x.id)):[];
    const currentTab=freshGemini.find(x=>x.id===p.id);
    if(!currentTab||currentTab.url!==p.url||freshGemini.length<=minKeep){
      remaining=freshGemini.length||remaining;
      continue;
    }
    if(isTabInUse(p.id)||managed.get(addrPrefix+p.id)!==beforeCheck){skipped.push({id:p.id,reason:'in-use'});continue;}
    let ok=false;
    try{ok=await close(p.id,signal,browser);}
    catch(e){if(signal.aborted)throw e;ok=false;}
    if(ok){
      closed++;
      closedIds.add(p.id);
      remaining=freshGemini.length-1;
      forgetTab(browser.address,p.id);
    }else{
      skipped.push({id:p.id,reason:'close-failed'});
    }
  }
  return {status:'ok',closed,kept:remaining,skipped};
}
const skipReasonLabel={
  draft:'초안 있음',generating:'응답 생성 중',approval:'승인 대기',dialog:'대화상자 열림',
  busy:'전송 중',moved:'URL 변경',in_use:'사용 중','in-use':'사용 중',unknown:'상태 확인 불가','close-failed':'닫기 실패'
};
export function formatCleanupReport(res){
  if(res.status==='off')return '전용 Chrome이 꺼져 있습니다.';
  if(res.status!=='ok')return '전용 탭을 정리할 수 없는 상태입니다 ('+res.status+').';
  const head=res.closed>0
    ?'정리 완료 · 닫은 탭 '+res.closed+'개 · 유지 '+res.kept+'개'
    :'정리할 유휴 탭이 없습니다 · 열린 Gemini 탭 '+res.kept+'개';
  if(!res.skipped?.length)return head;
  const counts=new Map();
  for(const s of res.skipped){
    const label=skipReasonLabel[s.reason]||'보류';
    counts.set(label,(counts.get(label)||0)+1);
  }
  const detail=[...counts.entries()].map(([k,n])=>k+' '+n).join(', ');
  return head+'\n건너뛴 탭 '+res.skipped.length+'개 ('+detail+')';
}
