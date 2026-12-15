import {dataDir} from './config.mjs';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, dirname, win32 } from 'node:path';
import { Notice } from './launcher.mjs';
import { digest,validProfileName } from './team-policy.mjs';
import { ownershipKeys } from './orchestration-actions.mjs';

const limit=1024*1024;
const uncertain=status=>['running','permission','unconfirmed'].includes(status);
const key=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const identifier=s=>typeof s==='string'&&/^[\w.:-]{1,256}$/.test(s);
const problem=()=>new Notice('MGWP 위임 이력을 확인하거나 저장할 수 없습니다. 로컬 orchestration-runs.json과 폴더 권한을 확인하세요.');
const safeTitle=t=>typeof t==='string'&&t.length>0&&[...t].length<=60&&!/[\p{C}\p{Zl}\p{Zp}]/u.test(t);
const fields=['project','owner','agentId','messageId','profile','profileHash','title','status','time','files'];
function valid(r){
  return r&&Object.keys(r).length===fields.length&&fields.every(f=>Object.hasOwn(r,f))&&
    key(r.project)&&key(r.owner)&&key(r.profileHash)&&identifier(r.agentId)&&identifier(r.messageId)&&
    validProfileName(r.profile)&&safeTitle(r.title)&&
    (uncertain(r.status)||['completed','failed','stopped','timeout','canceled'].includes(r.status))&&
    Number.isSafeInteger(r.time)&&r.time>=0&&Array.isArray(r.files)&&r.files.length<=12&&
    (uncertain(r.status)||!r.files.length)&&ownershipKeys('C:\\project',[{profile:r.profile,ownedFiles:r.files}]).length===r.files.length;
}

export function runScope(identity,proof){
  if(!identity||!identifier(identity.agentId)||typeof identity.workspaceId!=='string'||!identity.workspaceId||
     typeof proof?.path!=='string'||!proof.id)return null;
  return {project:digest([win32.normalize(proof.path).toLowerCase(),proof.id]),
    owner:digest([identity.workspaceId,identity.agentId])};
}

// One plugin handles all provider connections. Serialize read-modify-write, never
// truncate the live file, and never discard an unresolved reservation to make room.
let writing=Promise.resolve();
export function createRunStore(file=join(dataDir,'orchestration-runs.json')){
  async function read(){
    if(!file)throw problem();
    try{
      const folder=await lstat(dirname(file));
      if(!folder.isDirectory()||folder.isSymbolicLink())throw problem();
      const st=await lstat(file);
      if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>limit)throw problem();
      const handle=await open(file,'r');
      try{
        const check=await handle.stat();
        if(check.dev!==st.dev||check.ino!==st.ino||check.nlink!==1||check.size!==st.size)throw problem();
        const data=JSON.parse(await handle.readFile('utf8'));
        if(data?.version!==1||!Array.isArray(data.runs)||data.runs.length>512||!data.runs.every(valid)||
            new Set(data.runs.map(r=>r.agentId)).size!==data.runs.length)throw problem();
        return data.runs;
      }finally{await handle.close();}
    }catch(error){
      if(error.code==='ENOENT')return [];
      throw problem();
    }
  }
  async function list(scope){
    await writing;
    return (await read()).filter(r=>r.project===scope.project&&(r.owner===scope.owner||uncertain(r.status)));
  }
  async function save(scope,row,expected){
    const job=writing.then(async()=>{
      if(!file)throw problem();
      const item={project:scope.project,owner:scope.owner,agentId:row.agentId,messageId:row.messageId,
        profile:row.profile,profileHash:row.profileHash,title:row.title,status:row.status,time:Date.now(),
        files:uncertain(row.status)?row.files??[]:[]};
      if(!valid(item))throw problem();
      const rows=await read();
      const old=rows.find(r=>r.agentId===item.agentId);
      if(old&&(old.project!==item.project||old.owner!==item.owner)||
         (expected!==undefined&&old?.messageId!==expected))throw problem();
      const next=rows.filter(r=>r.agentId!==item.agentId);
      next.push(item);
      const kept=[],counts=new Map();
      for(const r of next.reverse()){
        const group=r.project+r.owner;
        const count=counts.get(group)??0;
        if(!uncertain(r.status)){
          if(count>=12||kept.length>=384)continue;
          counts.set(group,count+1);
        }
        kept.push(r);
      }
      const json=JSON.stringify({version:1,runs:kept.reverse()})+'\n';
      if(kept.length>512||Buffer.byteLength(json)>limit)throw problem();
      await mkdir(dirname(file),{recursive:true});
      const tmp=file+'.'+randomUUID()+'.tmp';
      const handle=await open(tmp,'wx',0o600);
      try{
        try{await handle.writeFile(json);await handle.sync();}finally{await handle.close();}
        await rename(tmp,file);
      }finally{await unlink(tmp).catch(()=>{});}
    }).catch(()=>{throw problem();});
    writing=job.catch(()=>{});
    return job;
  }
  return {list,save};
}
export const runStore=createRunStore();
