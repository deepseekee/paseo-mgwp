import {createInterface} from 'node:readline/promises';
import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {port} from './server/mcp-config.mjs';
import {cdpPort,dataDir} from './server/config.mjs';
import {action,ask,banner,failure,note,rule,status,tint,warn} from './setup-ui.mjs';
import {ensureTunnel,installed,interact} from './setup-deps.mjs';
import {startMcp} from './server/mcp.mjs';
import {instance} from './server/launcher.mjs';
import {oneCall} from './server/transport.mjs';

const tsExe=join(process.env.ProgramFiles||'C:\\Program Files','Tailscale','tailscale.exe');
export function origin(input,funnel){
  const value=input.trim();
  let url;
  try{url=new URL(value);}catch{}
  if(!url||!/^https:\/\/[a-z0-9.-]+(?::\d+)?\/?$/i.test(value)||!url.hostname.includes('.')||
    !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname)||Number(url.port)===cdpPort||
    (funnel&&!url.hostname.endsWith('.ts.net')))
    throw Error(funnel?'경로가 없는 https://…ts.net 주소를 입력하세요.':'경로가 없는 공개 HTTPS 주소를 입력하세요.');
  return url.origin;
}

// Only suggest an existing public root that proxies to this MCP port.
export function matchedFunnel(config){
  const matches=Object.entries(config?.Web||{}).filter(([name,site])=>
    config.AllowFunnel?.[name]===true&&/^[a-z0-9.-]+\.ts\.net:(443|8443|10000)$/i.test(name)&&
    ['http://127.0.0.1:'+port,'http://127.0.0.1:'+port+'/'].includes(site.Handlers?.['/']?.Proxy));
  return matches.length===1?origin('https://'+matches[0][0],true):null;
}
const executable=()=>existsSync(tsExe)?tsExe:'tailscale.exe';
function getConfig(service){
  try{
    return JSON.parse(execFileSync(executable(),[service,'status','--json'],{encoding:'utf8',timeout:5000,
      stdio:['ignore','pipe','ignore'],windowsHide:true}));
  }catch{return null;}
}
export function detectFunnel(){return matchedFunnel(getConfig('funnel'));}
function empty(config){
  return config&&typeof config==='object'&&!Array.isArray(config)&&
    Object.entries(config).every(([k,v])=>['TCP','Web','AllowFunnel','Services'].includes(k)&&
      (v===null||typeof v==='object'&&!Object.keys(v).length));
}
export async function offerFunnel(rl,read=getConfig,start=()=>interact(rl,()=>
  spawnSync(executable(),['funnel','--bg',String(port)],{stdio:'inherit',timeout:180000}))){
  const available=()=>empty(read('funnel'))&&empty(read('serve'));
  if(!available())return;
  warn('MCP 포트 '+port+'를 인터넷에 공개합니다. 공유는 재부팅 후에도 유지됩니다.');
  note('중지 명령   tailscale funnel --bg '+port+' off');
  if(!/^y$/i.test((await rl.question(ask('Tailscale Funnel 시작 [y/N]'))).trim()))return;
  await localEndpoint();
  if(!available())throw Error('Tailscale 공유 상태가 바뀌었습니다. 설정을 확인하세요.');
  note('승인 링크가 나타나면 브라우저에서 허용하세요.');
  if(start().status!==0)warn('Funnel 시작을 확인하지 못했습니다. 로그인 및 공유 권한을 확인하세요.');
}
export async function localEndpoint(){
  if(!Number.isInteger(port)||port<1024||port>65535||port===cdpPort)
    throw Error('MCP 포트는 Chrome 제어 포트와 다른 1024~65535 사이의 정수로 지정하세요.');
  try{
    const key=await readFile(join(dataDir,'mcp-secret'),'utf8');
    if(!/^[a-f0-9]{64}$/.test(key))throw Error();
    const path='/mcp/'+key;
    const res=await fetch('http://127.0.0.1:'+port+path,{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(3500),headers:{'Content-Type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{}})});
    if(!res.ok||(await res.json()).result?.serverInfo?.name!=='MGWP')throw Error();
    return path;
  }catch{
    throw Error('로컬 MCP 응답이 없습니다. 포트와 연결 키를 확인하세요.');
  }
}
const devmode='https://gemini.google.com/devmode';
async function openRegistration(){
  const signal=AbortSignal.timeout(4000);
  const browser=await instance(signal);
  if(['visible','standby'].includes(browser?.mode))
    await oneCall(browser.address,'Target.createTarget',{url:devmode,background:false},signal);
}
export async function connect(rl,io={ensureTunnel,detectFunnel,installed,offerFunnel,openRegistration}){
  banner('MCP 연결');
  action('[1]','Tailscale Funnel   '+tint('sea','기본 · Enter'));
  action('[2]','ngrok');
  action('[S]','나중에 연결');
  rule();
  warn('외부 공개에는 MCP 포트 '+port+'만 사용하세요. Chrome 제어 포트 '+cdpPort+'는 절대 공개하지 마세요.');
  const method=(await rl.question(ask('연결 방법 [1/2/S]'))).trim().toLowerCase()||'1';
  if(method==='s')return null;
  if(!['1','2'].includes(method))throw Error('1 또는 2를 선택하세요.');
  const funnel=method==='1';
  const service=funnel?'Tailscale Funnel':'ngrok';
  banner(funnel?'TAILSCALE FUNNEL':'NGROK');
  await io.ensureTunnel(funnel,rl);
  // A clean installation has no active Paseo turn. Keep a registration-only
  // listener alive until the user has finished linking the app in Gemini.
  try{await localEndpoint();}catch{await startMcp();await localEndpoint();}
  status(true,'MGWP MCP','127.0.0.1:'+port);
  const tsCommand=existsSync(tsExe)?'& "$env:ProgramFiles\\Tailscale\\tailscale.exe"':'tailscale';
  let found=funnel?io.detectFunnel():null;
  if(funnel&&!found&&io.installed('tailscale')){
    await rl.question(ask('Tailscale에 로그인한 뒤 Enter를 누르세요.'));
    await io.offerFunnel(rl);
    found=io.detectFunnel();
  }
  if(found){
    status(true,'Tailscale Funnel','기존 연결 확인');
    note(found);
  }else if(funnel){
    note('PowerShell에서 기존 Funnel 설정을 확인하세요. 다른 서비스 설정은 덮어쓰지 마세요.');
    note(tint('sky',tsCommand+' funnel status'));
    note('설정이 비어 있고 인터넷 공개에 동의할 때만 아래 명령을 실행하세요.');
    note(tint('sky',tsCommand+' funnel --bg '+port));
    note('처음 표시되는 링크에서 Funnel을 승인하세요.');
  }else{
    note('ngrok 계정 인증 후 별도 PowerShell에서 실행하세요.');
    note(tint('sky','ngrok http http://127.0.0.1:'+port+' --inspect=false'));
    note('Forwarding의 HTTPS 주소를 복사하고 ngrok 창을 열어 두세요.');
  }
  const prompt=found?'이 주소 사용 [Enter] 또는 다른 HTTPS 주소':
    funnel?'HTTPS 주소 입력 또는 설정 후 Enter로 자동 확인':'HTTPS 주소 입력';
  let host;
  while(!host){
    const input=(await rl.question(ask(prompt+'  ·  나중에 [S]'))).trim();
    if(/^s$/i.test(input))return null;
    try{host=input?origin(input,funnel):funnel?io.detectFunnel():null;}
    catch(e){warn(e.message);continue;}
    if(!host)warn('공개 주소를 확인하지 못했습니다. 터널 상태를 확인하세요.');
    if(!input&&found&&found!==host)throw Error('Funnel 설정이 바뀌었습니다. 다시 확인하세요.');
  }
  const path=await localEndpoint();
  banner('Gemini에 등록');
  await io.openRegistration().catch(()=>{});
  action('01',devmode+' 에서 + Create new 를 선택하세요.');
  action('02','MCP Server URL에 아래 전체 주소를 붙여 넣고 이름을 MGWP로 등록하세요.');
  warn('Gemini 등록을 마칠 때까지 이 창을 닫지 마세요.');
  warn('전체 주소에는 비밀 키가 들어 있습니다. 채팅이나 화면에 공유하지 마세요.');
  console.log();
  console.log(process.stdout.isTTY?host+path:'[비밀 주소는 대화형 창에서만 표시됩니다.]');
  console.log();
  for(;;){
    const answer=(await rl.question(ask('Gemini 등록을 마쳤으면 Enter  ·  나중에 [S]'))).trim();
    if(!answer)return service;
    if(/^s$/i.test(answer))return null;
  }
}
if(process.argv[1]&&resolve(process.argv[1]).toLowerCase()===fileURLToPath(import.meta.url).toLowerCase()){
  const rl=createInterface({input:process.stdin,output:process.stdout});
  try{
    const linked=await connect(rl);
    banner('MCP 연결');
    note(linked?linked+' · 등록 단계를 마쳤습니다. Paseo 첫 대화에서 연결을 확인하세요.':'MCP 등록을 보류했습니다.');
  }
  catch(e){failure(e.message);process.exitCode=1;}
  finally{rl.close();}
}
