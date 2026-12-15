import fs from 'node:fs/promises';
import {isAbsolute,join,resolve} from 'node:path';
import {Notice} from './launcher.mjs';

const limit=24*1024;
const stop=message=>{throw new Notice(message);};
const unsafe=()=>stop('인수인계 문서 또는 상위 폴더의 경로를 확인할 수 없습니다.');
const changed=()=>stop('읽는 동안 인수인계 문서나 상위 폴더가 변경되었습니다.');
const canonical=path=>process.platform==='win32'?path.toLowerCase():path;

async function inspect(path,signal,{file=false,optional=false}={}){
  signal.throwIfAborted();
  let st;
  try{st=await fs.lstat(path,{bigint:true});}
  catch(e){if(optional&&e.code==='ENOENT')return null;throw e;}
  if(!st.ino||st.isSymbolicLink())unsafe();
  if(file?(!st.isFile()||st.nlink!==1n):!st.isDirectory())unsafe();
  signal.throwIfAborted();
  if(canonical(await fs.realpath(path))!==canonical(path))unsafe();
  return st;
}

function verify(before,after){
  if(before.dev!==after.dev||before.ino!==after.ino||before.birthtimeNs!==after.birthtimeNs||
     before.ctimeNs!==after.ctimeNs||before.mtimeNs!==after.mtimeNs||before.size!==after.size||
     before.nlink!==after.nlink||before.isFile()!==after.isFile())changed();
}

async function readBytes(path,expected,signal){
  if(expected.size>BigInt(limit))stop('인수인계 문서는 24 KiB 이하여야 합니다.');
  signal.throwIfAborted();
  const {O_RDONLY,O_NOFOLLOW=0,O_NONBLOCK=0}=fs.constants;
  const handle=await fs.open(path,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
  try{
    signal.throwIfAborted();
    verify(expected,await handle.stat({bigint:true}));
    // 한 바이트 더 읽어 파일 증가를 감지하되 최초 크기를 기준으로 읽기량을 제한한다.
    const size=Number(expected.size),buffer=Buffer.alloc(size+1);
    let offset=0;
    while(offset<buffer.length){
      signal.throwIfAborted();
      const {bytesRead}=await handle.read(buffer,offset,buffer.length-offset,offset);
      if(!bytesRead)break;
      offset+=bytesRead;
    }
    signal.throwIfAborted();
    if(offset!==size)changed();
    verify(expected,await handle.stat({bigint:true}));
    return buffer.subarray(0,size);
  }finally{await handle.close();}
}

const mask='[숨김]';
const secretName=/(?:password|passwd|passphrase|secret|token|apikey|accesskey(?:id)?|privatekey|signingkey|authorization|credentials?|cookie|sessionid|connectionstring|databaseurl|webhookurl|signature|비밀번호|토큰|인증키|api키)$/i;
const secretField=/(?:^|[_. \t-])(?:key|auth|pwd|pass|jwt|sig|pat|session|dsn)$/i;
const token=/\b(?:sk[-_]|rk_(?:live|test)_|AIza|gh[pousr]_|github_pat_|glpat-|xox[baprs]-|npm_|AKIA|ASIA|ya29\.|eyJ[\w-]+\.)[\w.+/=-]{6,}/g;

function redact(raw){
  const text=raw.replace(/-----BEGIN [A-Z0-9 -]+-----[\s\S]*?(?:-----END [A-Z0-9 -]+-----|$)/gi,mask)
    .replace(/(\bBearer[ \t]+["']?)[^\s"',;<>]+/gi,'$1'+mask)
    .replace(/((?<![\w+.-])[a-z][\w+.-]*:\/\/)[^\s/@]+@/gi,'$1'+mask+'@')
    .replace(/(\/(?:mcp|webhooks?|bot)\/)[^\s?#"'<>]+/gi,'$1'+mask)
    .replace(/([?&#](?:code|sig|key|auth|jwt|token|secret|password|access_token|api[_-]?key|x-amz-signature)=)[^&#\s"'<>]+/gi,'$1'+mask)
    .replace(token,mask);
  // 환경 변수, 헤더, JSON 및 Markdown의 인증 필드는 값에 공백이 있어도 남기지 않는다.
  const labels=/(?<![\w가-힣.-])(["'\x60*]{0,2})([\w가-힣.-]+(?:[ \t]+(?:key|token|secret|password|키))?)\1[ \t]*[:=][ \t]*/gi;
  let result='',start=0;
  for(const match of text.matchAll(labels)){
    if(match.index<start)continue;
    const name=match[2];
    if(!secretName.test(name.replace(/[._ \t-]/g,''))&&!secretField.test(name))continue;
    const index=match.index+match[0].length;
    const value=text.slice(index).match(/^(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|[^\r\n]*)/)[0];
    if(!value)continue;
    result+=text.slice(start,index)+mask;
    start=index+value.length;
  }
  return result+text.slice(start);
}

export async function readHandoff(root,signal){
  try{
    signal.throwIfAborted();
    if(!isAbsolute(root))unsafe();
    const base=resolve(root),folder=join(base,'.paseo'),path=join(folder,'TEAM_HANDOFF.md');
    const project=await inspect(base,signal);
    const dir=await inspect(folder,signal,{optional:true});
    const file=dir&&await inspect(path,signal,{file:true,optional:true});
    const bytes=file&&await readBytes(path,file,signal);

    verify(project,await inspect(base,signal));
    if(dir)verify(dir,await inspect(folder,signal));
    if(file)verify(file,await inspect(path,signal,{file:true}));
    signal.throwIfAborted();
    if(!file)return null;
    let raw;
    try{raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
    catch{stop('인수인계 문서의 UTF-8 인코딩이 올바르지 않습니다.');}
    if(!raw.trim())stop('인수인계 문서가 비어 있습니다.');
    if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}]|\r(?!\n)/u.test(raw))
      stop('인수인계 문서에 허용되지 않는 제어문자가 있습니다.');
    const text=redact(raw);
    return {text,redacted:text!==raw};
  }catch(error){
    signal.throwIfAborted();
    if(error instanceof Notice)throw error;
    stop('인수인계 문서를 안전하게 읽을 수 없습니다.');
  }
}
