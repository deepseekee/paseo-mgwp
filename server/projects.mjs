import {dataDir,chromeProfile,paseoHome} from './config.mjs';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile,rename,unlink,stat,realpath} from 'node:fs/promises';
import {join,dirname,win32} from 'node:path';
import {Notice} from './launcher.mjs';

const stop=text=>{throw new Notice(text);};
const lower=p=>win32.normalize(p.replace(/^\\\\\?\\/,'')).replace(/\\$/,'').toLowerCase();
export const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&lower(a)===lower(b);
function inside(base,item){
  const r=win32.relative(base,item);
  return !r||(!win32.isAbsolute(r)&&r!=='..'&&!r.startsWith('..\\'));
}
const dataPath=()=>join(dataDir,'mcp-grants-v1.json');
export function validPath(path){
  if(typeof path!=='string'||!/^[A-Za-z]:[\\/]/.test(path)||/[\x00-\x1f<>:"|?*\u202a-\u202e\u2066-\u2069]/u.test(path.slice(2))||
    path.split(/[\\/]/).some(p=>/[ .]$/.test(p)))stop('로컬 프로젝트의 실제 폴더를 선택하세요.');
  const user=homedir();
  const protectedDirs=[dataDir,chromeProfile,paseoHome,join(user,'.paseo'),join(user,'AppData'),join(user,'.ssh'),
    join(user,'.aws'),join(user,'.codex'),join(user,'.gemini'),join(user,'.gnupg'),join(user,'.kube'),
    process.env.LOCALAPPDATA,process.env.SystemRoot,process.env.ProgramFiles,process.env['ProgramFiles(x86)']].filter(Boolean);
  if([win32.parse(path).root,user,join(user,'Desktop'),join(user,'Documents'),join(user,'Downloads')].some(d=>same(d,path))||
    protectedDirs.some(d=>inside(d,path)||inside(path,d)))stop('드라이브 전체, 사용자 홈, 도구·인증 폴더는 연결하지 않습니다. 프로젝트 폴더를 선택하세요.');
}
export async function identify(cwd){
  try{
    validPath(cwd);
    const path=await realpath(cwd);
    validPath(path);
    if(!same(cwd,path))stop('작업 경로가 링크입니다. 실제 폴더를 Paseo에서 열어 주세요.');
    const st=await stat(path,{bigint:true});
    if(!st.isDirectory()||st.ino===0n)stop('폴더의 고유 정보를 확인하지 못했습니다.');
    return {path,id:[st.dev,st.ino,st.birthtimeNs].join('-')};
  }catch(e){
    if(e instanceof Notice)throw e;
    stop('Paseo 프로젝트 폴더에 접근할 수 없습니다. 실제 폴더와 권한을 확인하세요.');
  }
}
const match=(a,b)=>a&&b&&same(a.path,b.path)&&a.id===b.id;
const storeQueues=new Map();
export function permissionStore(file=dataPath()){
  async function read(){
    try{
      const data=JSON.parse(await readFile(file,'utf8'));
      if(data.version!==1||!Array.isArray(data.folders)||
         !data.folders.every(x=>typeof x?.path==='string'&&typeof x?.id==='string'))throw new Error('format');
      return data;
    }catch(e){
      if(e.code==='ENOENT')return {version:1,folders:[]};
      stop('저장된 승인 정보를 읽지 못했습니다. 프로젝트 승인 파일을 확인하세요.');
    }
  }
  async function write(data){
    const temp=file+'.'+randomUUID()+'.tmp';
    try{
      await mkdir(dirname(file),{recursive:true});
      await writeFile(temp,JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx'});
      await rename(temp,file);
    }catch{
      await unlink(temp).catch(()=>{});
      stop('승인 정보를 저장하지 못했습니다. 전송하지 않았습니다.');
    }
  }
  function update(change){
    const key=lower(file);
    const job=(storeQueues.get(key)??Promise.resolve()).then(async()=>write(change(await read())));
    const next=job.catch(()=>{});
    storeQueues.set(key,next);
    return job.finally(()=>{if(storeQueues.get(key)===next)storeQueues.delete(key);});
  }
  return {read,write,
    async allowed(entry){return (await read()).folders.some(f=>match(f,entry));},
    remember:entry=>update(data=>({...data,folders:[...data.folders.filter(f=>!same(f.path,entry.path)),entry]})),
    forget:entry=>update(data=>({...data,folders:data.folders.filter(f=>!match(f,entry))})),
  };
}

const store=permissionStore();
async function validate(entry,signal){
  signal.throwIfAborted();
  if(!match(entry,await identify(entry.path))||!await store.allowed(entry))
    stop('폴더가 변경되었거나 승인이 해제되었습니다.');
  signal.throwIfAborted();
}
  async function authorize(cwd,signal,ask){
    const entry=await identify(cwd);
    signal.throwIfAborted();
    if(!await store.allowed(entry)){
      const answer=await ask?.({
        name:'mgwp_project_access',kind:'tool',
        title:'Gemini에 이 폴더 연결 · '+entry.path,
        description:'이 폴더의 파일 목록, 검색 결과와 텍스트 파일을 공개 HTTPS 터널을 통해 Gemini MCP에 제공합니다. 수정은 별도 승인합니다. 폴더 허용은 저장됩니다. 기밀 프로젝트는 거절하세요.',
        input:{project:entry.path,scope:'해당 폴더와 하위 파일',remember:true},
        actions:[{id:'remember',label:'이 폴더 허용 및 기억',behavior:'allow',variant:'primary'},{id:'cancel',label:'거절',behavior:'deny'}]
      });
      signal.throwIfAborted();
      if(!answer)stop('폴더 접근을 허용하지 않아 요청을 전송하지 않았습니다.');
      if(!match(entry,await identify(cwd)))stop('승인 중 프로젝트가 변경됐습니다. 전송하지 않았습니다.');
      signal.throwIfAborted();
      await store.remember(entry);
    }
    await validate(entry,signal);
    return entry;
  }

export const router={identify,authorize,validate};
export async function revoke(entry){
  await store.forget(entry);
}
