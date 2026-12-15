import {setTimeout as sleep} from 'node:timers/promises';
import {instance} from './launcher.mjs';
import {pageSocket} from './config.mjs';
import {backgroundTab,closeBackgroundTab,oneCall} from './transport.mjs';

const url='https://gemini.google.com/usage';
const unavailable=detail=>({status:'unavailable',problem:{kind:'no_quota',detail}});

// Only quota rows in the dedicated tab. Never collect sidebar text or account identifiers.
function readRows(expected){
  if(location.href!==expected)return null;
  const section=document.querySelector('bard-sidenav-content section,declared-route-island-page section,main section');
  if(!section)return null;
  return [...section.querySelectorAll('ul > li')].filter(li=>li.getClientRects().length)
    .map(li=>li.innerText.slice(0,300)).filter(text=>/%/.test(text)).slice(0,6);
}

function resetTime(text,weekly,now){
  const clock=/(오전|오후)?\s*(\d{1,2}):(\d{2})\s*(am|pm)?/i.exec(text);
  if(!clock)return;
  let hour=Number(clock[2]);
  const minute=Number(clock[3]),period=clock[1]||clock[4];
  if(minute>59||hour>23||period&&(hour<1||hour>12))return;
  if(period)hour=hour%12+(/pm|오후/i.test(period)?12:0);
  const date=new Date(now);
  date.setHours(hour,minute,0,0);
  const en=/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\b/i.exec(text);
  const ko=/(\d{1,2})월\s*(\d{1,2})일/.exec(text);
  if(en||ko){
    const month=en?'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').indexOf(en[1].toLowerCase()):Number(ko[1])-1;
    const day=Number((en||ko)[2]);
    date.setMonth(month,day);
    if(date<now)date.setFullYear(date.getFullYear()+1);
    if(date.getMonth()!==month||date.getDate()!==day)return;
  }else if(weekly)return;
  else if(date<now)date.setDate(date.getDate()+1);
  if(date-now<=(weekly?168:5)*3600000+60000)return date.toISOString();
}

export function parseQuota(rows,now=new Date()){
  const windows=[];
  for(const row of rows||[]){
    const lines=row.trim().split(/\n+/).map(s=>s.trim());
    const weekly=/^(weekly limit|weekly usage|주간 (?:한도|사용량(?: 한도)?))$/i.test(lines[0]);
    if(!weekly&&!/^(current usage|current session|현재 (?:사용량|세션)|5시간(?: 사용량)?(?: 한도)?)$/i.test(lines[0]))continue;
    const values=lines.filter(s=>/^(?:사용량\s*)?\d{1,3}(?:\.\d+)?\s*%\s*(?:used|사용(?:함|됨| 중)?)$/i.test(s));
    if(values.length!==1)continue;
    const usedPct=Number(values[0].match(/[\d.]+/)[0]);
    const id=weekly?'weekly':'five-hour';
    if(usedPct>100||windows.some(w=>w.id===id))continue;
    const reset=lines.find(s=>/resets|초기화|재설정/i.test(s));
    const resetsAt=reset&&resetTime(reset,weekly,now);
    windows.push({id,label:weekly?'주간':'5시간',shortLabel:weekly?'wk':'5h',summary:true,
      usedPct,remainingPct:100-usedPct,durationSeconds:(weekly?168:5)*3600,...(resetsAt?{resetsAt}:{})});
  }
  return windows;
}

async function readQuota(){
  const signal=AbortSignal.timeout(12500);
  let browser,id;
  try{
    browser=await instance(signal);
    if(!browser?.mode)return unavailable('MGWP 전용 Chrome에서 Gemini에 로그인하세요.');
    id=await backgroundTab(url,signal,browser);
    const expression='('+readRows.toString()+')('+JSON.stringify(url)+')';
    for(let i=0;i<32;i++){
      await sleep(300,undefined,{signal});
      const {result}=await oneCall(pageSocket+id,'Runtime.evaluate',{expression,returnByValue:true},signal);
      const windows=parseQuota(result?.value);
      if(windows.length)return {status:'available',observedAt:new Date().toISOString(),windows};
    }
    return unavailable('Gemini 설정 → 사용량 한도에서 표시되는 값을 확인하세요.');
  }catch{
    return unavailable('MGWP 전용 Chrome 연결과 Gemini 로그인을 확인하세요.');
  }finally{
    if(id)await closeBackgroundTab(id,AbortSignal.timeout(2000),browser).catch(()=>{});
  }
}

let pending;
export function fetchQuota(){
  return pending??=readQuota().finally(()=>{pending=undefined;});
}

export async function quotaText(){
  const report=await fetchQuota();
  if(report.status!=='available')return 'Gemini 구독 사용량 조회 불가 · '+report.problem.detail;
  return ['**Gemini 계정 사용량**',...report.windows.map(w=>
    '- '+w.label+' · '+w.usedPct+'% 사용 · '+Number(w.remainingPct.toFixed(2))+'% 남음'+
    (w.resetsAt?' · 초기화 '+new Date(w.resetsAt).toLocaleString('ko-KR'):''))].join('\n');
}
