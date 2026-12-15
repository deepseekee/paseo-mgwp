import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createWriteStream,existsSync} from 'node:fs';
import {mkdtemp,rmdir,unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {pipeline} from 'node:stream/promises';
import {fileURLToPath} from 'node:url';
import {chromePath} from './server/launcher.mjs';
import {ask,banner,failure,note,status,warn} from './setup-ui.mjs';

const local=process.env.LOCALAPPDATA;
const pf=process.env.ProgramFiles;
const packages={
  chrome:['Google Chrome','Google.Chrome','https://www.google.com/chrome/'],
  tailscale:['Tailscale','Tailscale.Tailscale','https://tailscale.com/download/windows'],
  ngrok:['ngrok','Ngrok.Ngrok','https://ngrok.com/download']
};

function onPath(exe){
  const r=spawnSync(join(process.env.SystemRoot,'System32','where.exe'),['$PATH:'+exe],
    {encoding:'utf8',windowsHide:true});
  return r.status===0;
}
export function installed(key){
  if(key==='chrome')return Boolean(chromePath());
  if(key==='tailscale')return existsSync(join(pf,'Tailscale','tailscale.exe'))||onPath('tailscale.exe');
  if(key==='ngrok')return onPath('ngrok.exe')||existsSync(join(local,'Microsoft','WinGet','Links','ngrok.exe'));
  throw Error('지원하지 않는 프로그램입니다.');
}

// Return control of stdin to the installer for its own agreement or UAC prompts.
export function interact(rl,fn){
  rl.pause();
  const raw=process.stdin.isRaw;
  if(raw)process.stdin.setRawMode(false);
  try{return fn();}
  finally{
    if(raw)process.stdin.setRawMode(true);
    rl.resume();
  }
}
function installPackage(key,rl){
  const [name,id,url]=packages[key];
  if(!onPath('winget.exe'))throw Error('Windows 앱 설치 관리자(WinGet)를 업데이트하거나 직접 설치하세요. '+url);
  note(name+'  ·  '+id+' 다운로드 및 설치 중');
  const r=interact(rl,()=>spawnSync('winget.exe',['install','--id',id,'--exact','--source','winget'],
    {stdio:'inherit'}));
  if(r.status!==0)throw Error(name+' 설치가 완료되지 않았습니다. '+url);
  if(!installed(key))throw Error(name+' 설치 후 창을 다시 열어 주세요. 설치 경로도 확인하세요. '+url);
  status(true,name,'설치 확인');
}
async function approve(rl,label){
  return /^y$/i.test((await rl.question(ask(label+' [Y/N]'))).trim());
}

export async function ensureTunnel(funnel,rl){
  const key=funnel?'tailscale':'ngrok';
  if(installed(key))return;
  const [name]=packages[key];
  warn(name+'을 찾지 못했습니다. 이미 터널을 사용한다면 N을 누르고 주소를 입력하세요.');
  if(!await approve(rl,name+' 자동 설치 (WinGet)'))return;
  try{installPackage(key,rl);}
  catch(e){warn(e.message);note('이미 연결된 HTTPS 주소가 있으면 계속 진행할 수 있습니다.');return;}
  note(funnel?'Tailscale을 열고 로그인하세요.':'새 PowerShell에서 ngrok config add-authtoken 명령으로 계정을 연결하세요.');
}

// Official release digests are pinned because the WinGet catalog can lag the SDK minimum.
const release='0.21.3';
const digests={
  x64:'dc1c69def9251e05072f518f9dc27fab29b6664b388975d8bfab7ff6bc14886c',
  arm64:'cb84b0c33bfece7c4478d136886cab0c03a251092d2b3ba41a304ef9ae29ba76'
};
const manual='https://paseo.sh/';
export async function saveVerified(response,file,digest){
  if(!response.ok||!response.body)throw Error('Paseo 다운로드 실패 (HTTP '+response.status+')');
  const hash=createHash('sha256');
  let bytes=0;
  await pipeline(response.body,async function*(parts){
    for await(const part of parts){
      bytes+=part.byteLength;
      if(bytes>250*1024*1024)throw Error('Paseo 파일이 예상 크기를 초과했습니다.');
      hash.update(part);
      yield part;
    }
  },createWriteStream(file,{flags:'wx'}));
  if(hash.digest('hex')!==digest)throw Error('Paseo 설치 파일의 SHA-256이 일치하지 않아 실행을 중단했습니다.');
}
async function installPaseo(rl){
  const arch=(process.env.PROCESSOR_ARCHITEW6432||process.env.PROCESSOR_ARCHITECTURE||'').toLowerCase();
  const target=arch==='amd64'?'x64':arch;
  if(!['x64','arm64'].includes(target))throw Error('Paseo를 직접 설치하세요. '+manual);
  const name='Paseo-Setup-'+release+'-'+target+'.exe';
  const folder=await mkdtemp(join(tmpdir(),'MGWP-'));
  const file=join(folder,name);
  try{
    note('Paseo '+release+'  ·  GitHub 공식 설치 파일 다운로드 및 SHA-256 확인 중');
    const url='https://github.com/getpaseo/paseo/releases/download/v'+release+'/'+name;
    await saveVerified(await fetch(url,{signal:AbortSignal.timeout(300000)}),file,digests[target]);
    note('검증 완료 · Paseo 설치 창에서 설치를 마치세요.');
    const r=interact(rl,()=>spawnSync(file,[],{stdio:'inherit'}));
    if(r.status!==0)throw Error('Paseo 설치가 완료되지 않았습니다.');
  }catch(e){throw Error(e.message+'  ·  직접 설치 후 다시 실행하세요. '+manual);}
  finally{
    await unlink(file).catch(()=>{});
    await rmdir(folder).catch(()=>{});
  }
}
function locatePaseo(){
  if(process.env.MGWP_PASEO_CLI)return process.env.MGWP_PASEO_CLI;
  return [join(local,'Programs','Paseo','resources','bin','paseo.cmd'),
    join(pf,'Paseo','resources','bin','paseo.cmd'),process.env.CLI].find(f=>f&&existsSync(f));
}
export function supportedVersion(version){
  const m=/^v?(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  return Boolean(m&&(+m[1]>0||+m[2]>21||(+m[2]===21&&+m[3]>=1)));
}
function paseoReady(){
  const cli=locatePaseo();
  if(!cli)return false;
  if(!existsSync(cli)||cli.includes('"'))throw Error('MGWP_PASEO_CLI 경로를 확인하세요.');
  const r=spawnSync(process.env.ComSpec,['/d','/s','/c','""%CLI%" --version"'],
    {windowsVerbatimArguments:true,env:{...process.env,CLI:cli},encoding:'utf8',timeout:20000,windowsHide:true});
  if(r.status!==0||!/^v?\d+\.\d+\.\d+$/.test(r.stdout.trim()))throw Error('Paseo 버전 확인 실패 · 설치 경로와 CLI 상태를 확인하세요.');
  return supportedVersion(r.stdout);
}

async function prepare(){
  const chrome=!installed('chrome');
  const paseo=!paseoReady();
  if(!chrome&&!paseo)return;
  banner('필요한 프로그램 설치');
  if(chrome)note('Google Chrome  ·  WinGet');
  if(paseo){
    note('Paseo Desktop '+release+'  ·  공식 GitHub 배포본');
    if(locatePaseo())warn('구버전 Paseo를 업데이트합니다. 작업을 저장하고 트레이에서 종료하세요.');
  }
  const rl=createInterface({input:process.stdin,output:process.stdout});
  try{
    const choice=(await rl.question(ask('[Y] 설치    [M] 관리    [N] 종료    선택 후 Enter를 누르세요.'))).trim().toLowerCase();
    if(choice!=='y'){
      // MGWP-Install.cmd opens the management menu on 2 and exits on 3.
      process.exitCode=choice==='m'?2:3;
      return;
    }
    if(chrome)installPackage('chrome',rl);
    if(paseo){
      await installPaseo(rl);
      if(!paseoReady())throw Error('Paseo 0.21.1 이상을 설치한 뒤 MGWP-Install.cmd를 다시 여세요.');
      status(true,'Paseo Desktop','설치 확인');
    }
  }finally{rl.close();}
}
if(process.argv[1]&&resolve(process.argv[1]).toLowerCase()===fileURLToPath(import.meta.url).toLowerCase()){
  try{await prepare();}
  catch(e){failure(e.message);process.exitCode=1;}
}
