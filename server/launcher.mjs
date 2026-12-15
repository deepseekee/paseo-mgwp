import {browserSocketOK,endpoint,cdpPort,dataDir,chromeProfile} from './config.mjs';
import {currentRoute,bindTab,selected,accountPrefix,homeOK,isTabInUse,managedSnapshot} from './routes.mjs';

import {windowCommand} from './approval.mjs';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir,writeFile,readFile,rename,unlink } from 'node:fs/promises';
import { createHash,randomUUID } from 'node:crypto';
import { join,dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export class Notice extends Error {}
const stop = message => { throw new Notice(message); };
export const chatOK = s => typeof s==='string' && /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app\/[a-zA-Z0-9_-]{4,100}$/.test(s);
const marker=()=>join(dataDir,'browser-mode.json');
const fingerprint=value=>createHash('sha256').update(value).digest('hex');
const supportedMode=mode=>mode==='standby'||mode==='visible'||mode==='headless';
export function ownMode(address,record){
  if(!browserSocketOK(address))return null;
  if(!supportedMode(record?.mode)||record.digest!==fingerprint(address))return null;
  return record.mode;
}
async function request(path,signal){
  signal.throwIfAborted();
  try{
    const res=await fetch(endpoint+path,{redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(2500)])});
    if(res.ok)return await res.json();
  }catch(e){
    signal.throwIfAborted();
    if(e.cause?.code==='ECONNREFUSED')return null;
  }
  stop('전용 Chrome의 '+cdpPort+' 포트 응답을 확인하지 못했습니다.');
}
export async function pages(signal){
  const list=await request('/json/list',signal);
  if(list===null)return null;
  if(!Array.isArray(list))stop('Chrome 탭 목록을 확인하지 못했습니다.');
  return list.filter(p=>p.type==='page' && (chatOK(p.url)||/^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app\/?$/.test(p.url)));
}
export async function instance(signal){
  const version=await request('/json/version',signal);
  if(version===null)return null;
  const address=version.webSocketDebuggerUrl;
  let record;
  try{record=JSON.parse(await readFile(marker(),'utf8'));}catch{}
  return {address,mode:ownMode(address,record)};
}
export function launchArgs(profile,url,mode='standby'){
  if(!supportedMode(mode))stop('지원하지 않는 Chrome 실행 방식입니다.');
  return [...(mode==='headless'?['--headless=new','--window-size=1440,1000']:mode==='standby'?['--start-minimized','--window-size=1440,1000']:[]),
    '--remote-debugging-address=127.0.0.1','--remote-debugging-port='+cdpPort,'--user-data-dir='+profile,
    chatOK(url)?url:'https://gemini.google.com/app'];
}
export function chromePath(){
  return [process.env.MGWP_CHROME_EXE,...[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA]
    .filter(Boolean).map(p=>join(p,'Google','Chrome','Application','chrome.exe'))].find(p=>p&&existsSync(p));
}
async function launch(url,signal,mode){
  const profile=chromeProfile;
  const exe=chromePath();
  if(!exe)stop('Google Chrome을 설치하거나 MGWP_CHROME_EXE를 설정하세요.');
  await mkdir(profile,{recursive:true});
  await mkdir(dirname(marker()),{recursive:true});
  signal.throwIfAborted();
  const child=spawn(exe,launchArgs(profile,url,mode),{shell:false,stdio:'ignore',detached:true});
  await new Promise((resolve,reject)=>{
    child.once('spawn',resolve);
    child.once('error',()=>reject(new Notice('전용 Chrome을 열 수 없습니다.')));
  });
  child.unref();
  // Record only a hash of this launch. Never store a debugging URL or Google data.
  for(let n=0;n<36;n++){
    await sleep(500);
    if(child.exitCode!==null)stop('전용 Chrome이 시작 중 종료됐습니다 (코드 '+child.exitCode+'). 전용 창 중복 실행 여부와 Chrome 상태를 확인하세요.');
    const version=await request('/json/version',AbortSignal.timeout(3200)).catch(()=>null);
    if(!version)continue;
    const address=version.webSocketDebuggerUrl;
    const record={mode,digest:fingerprint(String(address))};
    if(!ownMode(address,record)||child.exitCode!==null)stop('전용 Chrome을 확인하지 못했습니다.');
    const file=marker(),tmp=file+'.'+randomUUID()+'.tmp';
    try{
      await writeFile(tmp,JSON.stringify(record),{encoding:'utf8',flag:'wx',mode:0o600});
      await rename(tmp,file);
    }finally{await unlink(tmp).catch(()=>{});}
    signal.throwIfAborted();
    return;
  }
  stop('전용 Chrome이 응답하지 않습니다. MGWP-Install.cmd → 관리 → Gemini 전용 Chrome 열기를 선택하세요.');
}
export function verifyExisting(current){
  if(current && !supportedMode(current.mode))stop('기존 '+cdpPort+' Chrome이 열려 있습니다. 기존 전용 Chrome 창만 닫은 후 다시 보내세요.');
}
// Wait only for browser metadata. Never send, close, navigate or choose among multiple tabs.
export async function waitForGemini(expected,signal,{read=pages,identity=instance,pause=sleep,attempts=13}={}){
  signal.throwIfAborted();
  if(currentRoute()?.id){
    const page=await selected(signal);
    if(expected&&page.url!==expected)stop('배정된 탭의 대화가 변경됐습니다.');
    return page;
  }
  if(expected&&!chatOK(expected))stop('확인할 Gemini 대화 주소가 잘못됐습니다.');
  const start=await identity(signal);
  const disconnected=()=>stop('전용 Chrome 연결이 끊겼습니다. 본 질문은 전송하지 않았습니다. Paseo에서 한 번 다시 보내고 완료될 때까지 전용 창을 최소화해 두세요.');
  if(!start)disconnected();
  verifyExisting(start);
  let list,prior;
  for(let i=0;i<attempts;i++){
    signal.throwIfAborted();
    if(i)await pause(350,undefined,{signal});
    list=await read(signal);
    signal.throwIfAborted();
    if(list===null)disconnected();
    if(!Array.isArray(list))stop('전용 Chrome 탭 목록을 읽지 못했습니다. 본 질문을 전송하지 않았습니다.');
    const page=list.length===1?list[0]:null;
    if(page&&(!expected||page.url===expected)&&/^[a-f0-9]{32}$/i.test(page.id)){
      if(!i||prior?.id===page.id&&prior.url===page.url){
        const now=await identity(signal);
        signal.throwIfAborted();
        if(!now)disconnected();
        if(now.address!==start.address||now.mode!==start.mode)
          stop('확인 중 전용 Chrome이 변경됐습니다. 본 질문을 전송하지 않았습니다.');
        return page;
      }
      prior=page;
    }else prior=null;
  }
  if(!list.length)stop('전용 Chrome에 Gemini 대화 탭이 없습니다. 로그인 또는 페이지 로딩 상태를 확인하세요. 본 질문은 전송하지 않았습니다.');
  if(list.length>1)stop('전용 Chrome에서 Gemini 탭 '+list.length+'개가 감지됐습니다. 작업 중인 탭은 유지하고 중복된 Gemini 탭만 정리하세요. 본 질문은 전송하지 않았습니다.');
  if(expected&&list[0].url!==expected)stop('Gemini 탭은 1개지만 프로젝트에 저장된 마지막 대화와 주소가 다릅니다. 다른 대화에 질문을 보내지 않았습니다.');
  if(prior)stop('Gemini 탭이 아직 전환 중입니다. 잠시 후 Paseo에서 다시 보내세요. 본 질문은 전송하지 않았습니다.');
  stop('전용 Chrome의 탭 식별자를 확인할 수 없습니다. 본 질문은 전송하지 않았습니다.');
}
export async function catalogBrowser(signal){
  const current=await instance(signal);
  if(current||process.env.MGWP_CHROME_MODE==='standby'||
    !existsSync(join(chromeProfile,'Default','Preferences')))return current;
  await launch(null,signal,'headless');
  return instance(signal);
}
export async function ensureChrome(url,signal){
  const current=await instance(signal);
  verifyExisting(current);
  if(!current){
    const initialized=existsSync(join(chromeProfile,'Default','Preferences'));
    const background=process.env.MGWP_CHROME_MODE==='standby'?'standby':'headless';
    await launch(url,signal,initialized?background:'visible');
  }
  if(currentRoute()){
    const opened=await bindTab(url,!current,signal);
    if(!current)await windowAction('minimize',signal).catch(()=>false);
    return opened||!current;
  }
  await waitForGemini(null,signal,{attempts:current?13:24});
  if(!current)await windowAction('minimize',signal).catch(()=>false);
  return !current;
}

export async function windowAction(action,signal,io={}){
  const {who=instance,read=pages,cmd=windowCommand,routeOf=currentRoute}=io;
  const current=await who(signal);
  if(!supportedMode(current?.mode))return false;
  if(action==='minimize'&&current.mode!=='standby')return false;
  const list=await read(signal);
  const route=routeOf();
  if(current.mode==='headless'){
    if(action!=='show')return false;
    const id=route?.id||route?.pending||list?.find(p=>chatOK(p.url)||homeOK(p.url))?.id;
    const exe=chromePath();
    if(!exe||!/^[a-f0-9]{32}$/i.test(id)||!list?.some(p=>p.id===id&&(chatOK(p.url)||homeOK(p.url)))||
      (route?.browser&&route.browser.address!==current.address))return false;
    const target=endpoint+'/devtools/inspector.html?ws=127.0.0.1:'+cdpPort+'/devtools/page/'+id;
    const viewer=spawn(exe,['--app='+target],{shell:false,stdio:'ignore',detached:true});
    viewer.on('error',()=>{});
    viewer.unref();
    return true;
  }
  if(route?.id){
    const p=list?.find(x=>x.id===route.id);
    return p&&current.address===route.browser.address?cmd(p,action,signal):false;
  }
  if(list?.length>1&&action==='check'){
    const matches=await Promise.all(list.map(p=>cmd(p,action,signal)));
    const found=matches.indexOf(true);
    if(found>=0&&route)route.pending=list[found].id;
    return found>=0;
  }
  const target=route?.pending?list?.find(p=>p.id===route.pending):
    list?.length===1?list[0]:
    !route&&action==='show'?list?.find(p=>/^[a-f0-9]{32}$/i.test(p.id)):null;
  return target?cmd(target,action,signal):false;
}

const allTabs=signal=>request('/json/list',signal);
function formatIdleAge(entry,active,nowTs){
  if(active)return '사용 중';
  if(!entry)return '미추적';
  const mins=Math.floor(Math.max(0,nowTs-entry.lastUsed)/60000);
  if(mins<1)return '방금 사용';
  if(mins<60)return mins+'분 유휴';
  return Math.floor(mins/60)+'시간 유휴';
}
export async function describeChrome(signal,io={}){
  const {who=instance,tabs=allTabs,managed=managedSnapshot,inUse=isTabInUse,now=Date.now}=io;
  const current=await who(signal);
  if(!current)return '전용 Chrome이 꺼져 있습니다. 다음 요청에서 자동으로 실행합니다.';
  if(!supportedMode(current.mode))return cdpPort+' 포트를 다른 프로그램이 사용 중입니다. 기존 창을 변경하지 않았습니다.';
  const rawTabs=await tabs(signal);
  const targets=rawTabs?.filter?.(p=>p.type==='page');
  const countGemini=targets?.filter(p=>chatOK(p.url)||homeOK(p.url)).length;
  const info=targets&&{gemini:countGemini,other:targets.length-countGemini};
  const count=info?' · Gemini 탭 '+info.gemini+'개 · 기타 탭 '+info.other+'개':' · 탭 정보 확인 불가';
  const header=(current.mode==='headless'?'백그라운드 모드':current.mode==='standby'?'작업 표시줄 모드':'수동 표시 모드')+count;
  if(!Array.isArray(rawTabs))return header;
  const gemini=rawTabs.filter(p=>p?.type==='page'&&(chatOK(p.url)||homeOK(p.url)));
  if(!gemini.length)return header;
  const snap=managed(current.address),nowTs=now();
  const lines=gemini.slice(0,15).map(p=>{
    const acct=accountPrefix(p.url)||'기본';
    const rawId=chatOK(p.url)?p.url.split('/app/')[1]:'';
    const shortId=rawId?(rawId.length>20?rawId.slice(0,12)+'…':rawId):'시작 화면(/app)';
    return '- ['+acct+'] `'+shortId+'` · '+formatIdleAge(snap.get(p.id),inUse(p.id),nowTs);
  });
  if(gemini.length>15)lines.push('- …외 '+(gemini.length-15)+'개');
  return header+'\n'+lines.join('\n');
}
export async function control(action,signal,{who=instance}={}){
  if(!['status','show','stop'].includes(action))stop('Invalid action');
  const current=await who(signal);
  if(action==='status')return current?(supportedMode(current.mode)?current.mode:'unmanaged'):'off';
  verifyExisting(current);
  if(current){
    if(current.mode==='headless'){
      if(action==='stop'){
        const {oneCall}=await import('./transport.mjs');
        await oneCall(current.address,'Browser.close',{},signal).catch(async error=>{
          if((await who(signal))?.address===current.address)throw error;
        });
        return 'Dedicated headless Chrome closed.';
      }
      if(await windowAction('show',signal))return '개발자 도구에서 Toggle screencast를 눌러 Gemini 탭을 확인하세요.';
      return '작업을 마친 후 chrome-control.mjs가 있는 폴더에서 node chrome-control.mjs stop을 실행하고 MGWP-Install.cmd → 관리 → Gemini 전용 Chrome 열기를 선택하세요.';
    }
    if(action==='show'&&await windowAction('show',signal))return '열린 Chrome 창에서 Gemini 탭을 확인하세요.';
    return '작업 표시줄에서 전용 Chrome 창을 확인하세요. 종료하려면 창을 닫으세요.';
  }
  if(action==='stop')return 'off';
  if(await who(signal))stop('Chrome is already running.');
  await launch(undefined,signal,'visible');
  return '로그인이나 승인을 마치면 전용 Chrome 창을 닫으세요.';
}
