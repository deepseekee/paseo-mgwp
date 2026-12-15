import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {promisify} from 'node:util';
import {browserSocketOK,cdpPort,chromeProfile} from './server/config.mjs';
import {chromePath,instance} from './server/launcher.mjs';
import {oneCall} from './server/transport.mjs';
import {ask,note,warn} from './setup-ui.mjs';

// A clean install may have removed browser-mode.json while Chrome was running.
// This fallback is for interactive setup only. Never adopt an untracked browser.
const inspect=String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$listener=@(Get-NetTCPConnection -State Listen -LocalPort ([int]$env:MGWP_PORT))
if($listener.Count -ne 1 -or $listener[0].LocalAddress -ne '127.0.0.1'){exit 1}
$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$listener[0].OwningProcess)
if($p.Name -ne 'chrome.exe' -or $p.ExecutablePath -ne $env:MGWP_EXE -or !$p.CreationDate){exit 1}
@{id=($p.ProcessId.ToString()+'-'+$p.CreationDate.Ticks);args=$p.CommandLine} | ConvertTo-Json -Compress
`;
export function dedicatedArgs(line){
  // Only accept simple Windows arguments as emitted by launchArgs, including quoted paths.
  if(!line||/[\r\n]|\\\"/.test(line))return false;
  const parts=line.match(/(?:[^\s"]+|"[^"]*")+/g);
  if(!parts||parts.join(' ')!==line.trim())return false;
  const args=parts.slice(1).map(p=>p.replaceAll('"','').toLowerCase());
  const exact=(key,value)=>{
    const found=args.filter(p=>p.split('=')[0]===key);
    return found.length===1&&found[0]===key+'='+value;
  };
  return exact('--remote-debugging-address','127.0.0.1')&&exact('--remote-debugging-port',String(cdpPort))&&
    exact('--user-data-dir',chromeProfile.toLowerCase())&&!args.some(p=>p.startsWith('--type='));
}
export async function owner(){
  const exe=chromePath();
  if(!exe||process.platform!=='win32')return null;
  try{
    const shell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const {stdout}=await promisify(execFile)(shell,['-NoProfile','-NonInteractive','-Command',inspect],
      {windowsHide:true,timeout:8000,env:{...process.env,MGWP_PORT:String(cdpPort),MGWP_EXE:exe}});
    const {id,args}=JSON.parse(stdout);
    return /^\d+-\d+$/.test(id)&&dedicatedArgs(args)?id:null;
  }catch{return null;}
}

export async function recoverChrome(rl,current,io={owner,instance,oneCall,sleep}){
  const address=current.address;
  const id=browserSocketOK(address)&&await io.owner();
  if(!id)throw Error(cdpPort+' 포트가 MGWP 전용 Chrome인지 확인할 수 없어 종료하지 않았습니다. 포트 사용 상태를 확인하세요.');
  warn(cdpPort+' 포트에 이전 MGWP 전용 Chrome이 실행 중입니다.');
  note('종료하면 전용 창의 모든 탭이 닫힙니다. 진행 중인 작업을 먼저 저장하세요.');
  const answer=(await rl.question(ask('기존 전용 Chrome을 종료하고 다시 열까요? [Y/N]  나중에 [S]'))).trim().toLowerCase();
  if(answer==='s')return 'skip';
  if(answer!=='y'){
    note('종료하지 않았습니다.');
    return (await rl.question(ask('직접 닫은 뒤 재시도 [Enter]  나중에 [S]'))).trim().toLowerCase()==='s'?'skip':'retry';
  }
  note('전용 Chrome을 확인하고 종료하는 중입니다…');
  const sameProcess=await io.owner()===id;
  const read=()=>io.instance(AbortSignal.timeout(3500));
  const live=await read();
  if(!live)return 'retry';
  if(!sameProcess||live.address!==address||live.mode)
    throw Error('확인 중 Chrome이 바뀌어 종료하지 않았습니다. 다시 확인하세요.');
  // Browser.close can disconnect before its response. Wait for the port to be
  // released and never escalate to killing a process by name or PID.
  await io.oneCall(address,'Browser.close',{},AbortSignal.timeout(5000)).catch(()=>{});
  for(let i=0;i<24;i++){
    await io.sleep(250);
    const running=await read();
    if(!running){await io.sleep(500);return 'retry';}
    if(running.address!==address)throw Error('포트를 사용 중인 프로그램이 바뀌었습니다. 상태를 확인하세요.');
  }
  throw Error('전용 Chrome이 아직 종료되지 않았습니다. 창에 저장 확인이 표시되면 처리한 뒤 재시도하세요.');
}
