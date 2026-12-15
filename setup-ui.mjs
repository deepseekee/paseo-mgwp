import {existsSync,readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {dirname,join,resolve} from 'node:path';

let version;
try{({version}=JSON.parse(readFileSync(new URL('./package.json',import.meta.url),'utf8')));}
catch{}
if(!version){
  console.error('[!] package.json을 읽을 수 없습니다. ZIP 전체를 새 폴더에 풀어 주세요.');
  process.exit(1);
}
const color=process.stdout.isTTY && !process.env.NO_COLOR && process.env.TERM!=='dumb';
const width=Math.min(72,Math.max(32,(process.stdout.columns||80)-4));
const ink={sea:'74;229;201',sky:'109;183;255',dim:'156;175;204',warn:'255;202;110',red:'255;132;137'};
const esc=code=>color?'\x1b['+code+'m':'';
const fg=name=>esc('38;2;'+ink[name]);
const reset=esc(0);
const line=(msg='')=>console.log('  '+msg);
export const tint=(name,value)=>fg(name)+value+reset;
export const note=msg=>line('  '+msg);
export const warn=msg=>note(tint('warn',msg));
export const action=(n,msg)=>note(tint('sea',n)+'   '+msg);
export const rule=()=>line(tint('dim',(color?'─':'-').repeat(width)));
export const failure=msg=>line(tint('red','  [!]  ')+msg);
export const ask=label=>'    '+tint('sea','> ')+label+' ';

export function banner(title){
  if(process.stdout.isTTY)process.stdout.write('\x1b[2J\x1b[H');
  line(tint('sea','MGWP '+version+' '+title));
  console.log();
}
export function status(ok,name,detail=''){
  note(tint(ok?'sea':'red',ok?'[OK]':'[!!]')+'  '+name.padEnd(18)+' '+tint('dim',detail));
}
function existingPlugin(){
  // Check the same local configuration as update.mjs, even when Paseo is closed.
  const home=process.env.PASEO_HOME||join(homedir(),'.paseo');
  try{
    const config=readFileSync(join(home,'config.json'),'utf8').replace(/^\uFEFF/,'');
    return JSON.parse(config).plugins?.['paseo-mgwp'];
  }catch{return undefined;}
}
function registered(entry){
  banner('Paseo 플러그인 설치');
  note('MGWP가 이미 Paseo에 등록되어 있습니다.');
  if(entry?.path)note('등록 폴더   '+entry.path);
  if(entry?.enabled===false)note('Paseo의 Settings → Plugins에서 MGWP를 켜세요.');
  action('[M]','관리     [N]  종료');
  process.exitCode=2;
}
function register(){
  banner('Paseo 플러그인 설치');
  note('Paseo에 MGWP를 등록하고 있습니다…');
  const result=spawnSync(process.env.ComSpec,['/d','/s','/c','""%CLI%" plugin install "%MGWP_ROOT%""'],{
    windowsVerbatimArguments:true,windowsHide:true,encoding:'utf8',
    env:{...process.env,MGWP_ROOT:dirname(fileURLToPath(import.meta.url))}
  });
  if(result.status===0)return;
  const output=[result.stderr,result.stdout,result.error?.message].filter(Boolean).join('\n');
  // Another installer can register the plugin after the first check.
  if(/Plugin ID ["']paseo-mgwp["'] is already configured\b/i.test(output))return registered(existingPlugin());
  const reason=output.split(/\r?\n/).map(s=>s.trim()).find(s=>s&&!s.startsWith('Trusting plugin code:'));
  failure('MGWP를 등록하지 못했습니다.');
  if(reason)note(reason.replace(/\s+requestType=.*/,''));
  note('Paseo 실행 상태와 Settings → Plugins를 확인하세요.');
  action('[R]','다시 시도     [N]  종료');
  process.exitCode=1;
}
async function start(mode){
  if(mode==='manage'){
    banner('관리');
    action('[1]','기존 설치 업데이트');
    action('[2]','Gemini 전용 Chrome 열기');
    action('[3]','프로젝트 접근 권한 관리');
    action('[4]','MCP 연결 설정');
    rule();
    action('[B]','처음 화면으로     [0]  종료');return;
  }
  if(mode==='update'){
    banner('업데이트');
    note('새 ZIP을 기존 설치 폴더 밖에 풀었는지 확인하세요.');
    note('작업 표시줄의 트레이에서 Paseo를 종료하세요.');
    note('교체할 파일은 자동으로 백업합니다.');
    rule();action('[Y]','업데이트     [N]  돌아가기');return;
  }
  if(mode==='register')return register();
  if(mode!=='install')throw Error('지원하지 않는 작업입니다.');
  const entry=existingPlugin();
  if(entry)return registered(entry);
  banner('Paseo 플러그인 설치');
  const node=Number(process.versions.node.split('.')[0])>=24;
  const cli=Boolean(process.env.CLI&&existsSync(process.env.CLI));
  const complete=['paseo-plugin.json','index.server.ts','server/provider.mjs','server/browser.mjs',
    'setup-wizard.mjs','setup-chrome.mjs','mcp-setup.mjs','server/mcp.mjs'].every(f=>existsSync(new URL(f,import.meta.url)));
  const chrome=node&&complete&&Boolean((await import('./server/launcher.mjs')).chromePath());
  if(!node||!cli||!chrome||!complete){
    if(!node)failure('Node.js 24 이상을 설치하세요.');
    if(!cli)failure('Paseo Desktop 설치 경로를 확인하세요.');
    if(!chrome&&complete)failure('Google Chrome 설치 경로를 확인하세요.');
    if(!complete)failure('ZIP 전체를 다시 풀어 주세요.');
    note('확인 후 MGWP-Install.cmd를 다시 실행하세요.');
    process.exitCode=1;return;
  }
  note('Paseo를 실행한 상태에서 Settings → Plugins → Enable plugins를 켜세요.');
  note('설치 폴더   '+fileURLToPath(new URL('.',import.meta.url)));
  note('설치 후에는 이 폴더를 옮기거나 삭제하지 마세요.');
  action('[Y]','등록하고 설치     [M]  관리     [N]  종료');
}
if(process.argv[1]&&resolve(process.argv[1]).toLowerCase()===fileURLToPath(import.meta.url).toLowerCase()){
  try{await start(process.argv[2]);}
  catch(e){failure(e.message);process.exitCode=1;}
}
