import {lstat,realpath} from 'node:fs/promises';
import {join,win32} from 'node:path';
import {Notice} from './launcher.mjs';
import {childProvider,readOnlyProfile,validProfileName} from './team-policy.mjs';

const stop=message=>{throw new Notice(message);};
const hidden=/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
const visible=value=>typeof value==='string'&&value.trim()&&!hidden.test(value);
const device=/^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i;
const protectedName=/^(?:allowlist\.toml|secret\.key|current-mcp-url\.txt|id_(?:rsa|ed25519|ecdsa|dsa).*|.*\.(?:pem|p12|pfx|key)|credentials\.json|secrets\.json|node_modules|\$recycle\.bin|system volume information)$/i;

function relativeFile(path){
  if(!visible(path)||[...path].length>240)stop('ownedFiles에는 240자 이내의 파일 경로를 입력하세요.');
  const parts=path.split(/[\\/]/);
  for(const part of parts){
    if(!part||part!==part.trim()||part.startsWith('.')||part.endsWith('.')||part==='~'||
       /[<>:"|?*\[\]{}]|~[0-9]/.test(part)||device.test(part)||protectedName.test(part))
      stop('ownedFiles에는 보호된 이름이나 특수 경로 없이 프로젝트 상대 파일 경로만 지정하세요.');
  }
  return parts.join('/');
}

function checkedFiles(actions){
  const seen=[];
  return actions.map(action=>{
    const files=action?.ownedFiles;
    if(!Array.isArray(files)||files.length>12)stop('ownedFiles는 파일이 최대 12개인 배열이어야 합니다.');
    return files.map(file=>{
      const path=relativeFile(file),key=path.toLowerCase();
      if(seen.some(p=>p===key||p.startsWith(key+'/')||key.startsWith(p+'/')))
        stop('같은 배치의 ownedFiles에 중복되거나 부모와 자식으로 겹치는 경로가 있습니다.');
      seen.push(key);
      return path;
    });
  });
}

function fields(value,keys){
  if(!value||typeof value!=='object'||Array.isArray(value)||
     Object.keys(value).length!==keys.length||!keys.every(key=>Object.hasOwn(value,key)))
    stop('위임 요청에 필수 필드가 누락되었거나 허용되지 않은 필드가 있습니다.');
}
const rootKeys=['version','nonce','max_parallel','actions'];
const actionKeys=['type','profile','title','prompt','ownedFiles'];

export function parseActionBlock(text,nonce,profiles,targets=new Map()){
  if(typeof text!=='string'||Buffer.byteLength(text)>8192)return null;
  const match=/^```mgwp-actions\r?\n([\s\S]*)\r?\n```$/.exec(text.trim());
  if(!match)return null;
  let block;
  try{block=JSON.parse(match[1]);}catch{return null;}
  fields(block,rootKeys);
  if(block.version!==1)stop('위임 요청은 버전 1만 지원합니다.');
  if(!visible(block.nonce)||block.nonce!==nonce)stop('위임 요청의 nonce가 이번 요청과 일치하지 않습니다.');
  if(!Number.isInteger(block.max_parallel)||block.max_parallel<1||block.max_parallel>3)
    stop('max_parallel은 1~3 사이의 정수여야 합니다.');
  const {actions}=block;
  if(!Array.isArray(actions)||actions.length<1||actions.length>3)stop('위임 작업은 1~3개만 지정하세요.');
  let keyCount=rootKeys.length;
  const seenTargets=new Set();
  for(const action of actions){
    const type=action?.type;
    if(!['spawn','followup','status'].includes(type))stop('지원하지 않는 위임 작업입니다.');
    const keys=type==='spawn'?actionKeys:type==='followup'?[...actionKeys,'agentId']:['type','agentId'];
    fields(action,keys);
    keyCount+=keys.length;
    if(type!=='spawn'){
      const target=targets.get(action.agentId);
      if(!target||!visible(action.agentId)||seenTargets.has(action.agentId))
        stop('이 팀 리드가 추적한 고유한 에이전트만 지정하세요.');
      seenTargets.add(action.agentId);
      if(type==='status'){
        if(actions.some(a=>a?.type!=='status'))stop('상태 조회와 위임 작업을 섞을 수 없습니다.');
        continue;
      }
      if(!target.canFollowup||action.profile!==target.profile)
        stop('이 에이전트는 현재 후속 지시를 받을 수 없습니다.');
    }
    const matches=Array.isArray(profiles)?profiles.filter(p=>p?.name===action.profile):[];
    if(!validProfileName(action.profile)||matches.length!==1||!childProvider(matches[0].provider))
      stop('위임 가능한 Paseo 프로필의 고유한 이름을 지정하세요.');
    if(action.ownedFiles?.length&&readOnlyProfile(matches[0]))
      stop('읽기 전용 프로필에는 수정 파일을 지정할 수 없습니다.');
    if(!visible(action.title)||[...action.title].length>60)stop('작업 제목은 제어문자 없이 1~60자로 입력하세요.');
    if(!visible(action.prompt)||Buffer.byteLength(action.prompt)>4096)
      stop('작업 지시는 제어문자 없이 UTF-8 기준 1~4096바이트로 입력하세요.');
  }
  const files=actions[0].type==='status'?null:checkedFiles(actions);
  // JSON.parse가 중복 키를 덮어쓰므로 원문에서도 문자열 값 안의 따옴표를 건너뛰며 키를 센다.
  let count=0;
  for(const token of match[1].matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?/g))if(token[1])count++;
  if(count!==keyCount)stop('위임 요청에 중복 필드가 있습니다.');
  if(files)actions.forEach((action,i)=>{action.ownedFiles=files[i];});
  return block;
}

const pathKey=path=>win32.normalize(path.replace(/^\\\\\?\\/,'')).replace(/\\$/,'').toLowerCase();
export function ownershipKeys(cwd,actions){
  return checkedFiles(actions).flat().map(path=>pathKey(win32.join(cwd,path)));
}

async function checkEntry(path,file,signal,allowMissing){
  signal.throwIfAborted();
  let st;
  try{st=await lstat(path);}catch(error){
    if(allowMissing&&error.code==='ENOENT')return false;
    throw error;
  }
  signal.throwIfAborted();
  if(st.isSymbolicLink())stop('수정 경로에 심볼릭 링크나 정션을 사용할 수 없습니다.');
  if(file&&(!st.isFile()||st.nlink!==1))stop('수정 대상은 하드링크가 없는 일반 파일이어야 합니다.');
  if(!file&&!st.isDirectory())stop('수정 경로의 상위 항목이 폴더가 아닙니다.');
  if(pathKey(await realpath(path))!==pathKey(path))stop('수정 경로가 프로젝트의 실제 경로와 일치하지 않습니다.');
  return true;
}

export async function validateOwnedFiles(cwd,actions,signal){
  signal.throwIfAborted();
  const files=checkedFiles(actions).flat();
  try{
    if(files.length)await checkEntry(cwd,false,signal,false);
    for(const file of files){
      const parts=file.split('/');
      let path=cwd;
      for(const [i,part] of parts.entries()){
        path=join(path,part);
        if(!await checkEntry(path,i===parts.length-1,signal,true))break;
      }
    }
    signal.throwIfAborted();
  }catch(error){
    signal.throwIfAborted();
    if(error instanceof Notice)throw error;
    stop('수정할 파일과 상위 폴더의 실제 경로 및 접근 권한을 확인할 수 없습니다.');
  }
}
