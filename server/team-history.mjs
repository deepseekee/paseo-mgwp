import { Notice } from './launcher.mjs';
import { runScope } from './run-store.mjs';
import { launchDigest } from './team-policy.mjs';
import { ownershipKeys } from './orchestration-actions.mjs';

export const unsettled=r=>['running','permission','unconfirmed'].includes(r.status);
export const conflict=(a,b)=>a===b||a.startsWith(b+'\\')||b.startsWith(a+'\\');
const missing=()=>new Notice('기존 에이전트의 부모, 프로필 또는 마지막 작업이 달라 후속 지시를 보내지 않았습니다. !mgwp agents 로 상태를 확인하세요.');
const keyOf=(record,profiles)=>profiles.find(p=>p.name===record.profile&&launchDigest(p)===record.profileHash);

export async function checkedTarget(client,row,profile,signal){
  if(!row?.agentId||!row.messageId||!profile||launchDigest(profile)!==row.profileHash||
      row.status!=='completed'||!row.canFollowup)throw missing();
  const target={agentId:row.agentId,messageId:row.messageId};
  const live=await client.inspectChild({...target,profile,signal});
  signal.throwIfAborted();
  if(!live?.canFollowup||!['idle','closed'].includes(live.status))throw missing();
  return target;
}

// Only an approved project and a host-supplied parent identity can restore
// history. Model-facing aliases are regenerated from the current snapshot.
export function tracking(store,client,proof,history,signal){
  const scope=runScope(client?.identity,proof);
  async function save(row,expected){
    if(scope&&row.agentId&&row.messageId)await store.save(scope,row,expected);
  }
  async function reload(profiles){
    if(!scope)return;
    const records=(await store.list(scope)).filter(r=>r.owner===scope.owner);
    signal.throwIfAborted();
    const rows=[];
    // Reconcile every reservation, including ones older than the visible history.
    // Bound each group of SDK requests even if a previous run was interrupted.
    async function inspect(row){
      const profile=keyOf(row,profiles);
      const live=profile&&await client.inspectChild({agentId:row.agentId,messageId:row.messageId,profile,signal});
      signal.throwIfAborted();
      row.canFollowup=false;
      if(live?.status==='idle'||live?.status==='closed'){
        row.closed=live.status==='closed';
        // Never replay a submission with an unknown outcome. Only a matching
        // terminal turn can become the next target after an interrupted save.
        if(unsettled(row)){
          row.status=live.canFollowup?'completed':'stopped';
          row.files=[];
          await save(row,row.messageId);
        }
        row.canFollowup=row.status==='completed'&&live.canFollowup;
      }else if(live?.status==='failed'){
        if(unsettled(row)){
          row.status='failed';
          row.files=[];
          await save(row,row.messageId);
        }else row.status='failed';
      }else if(live?.status==='running'||live?.status==='permission')row.status=live.status;
      else row.status=unsettled(row)?'unconfirmed':'unavailable';
      return row;
    }
    for(let i=0;i<records.length;i+=4){
      signal.throwIfAborted();
      rows.push(...await Promise.all(records.slice(i,i+4).map(inspect)));
    }
    signal.throwIfAborted();
    const recent=rows.filter(r=>!unsettled(r)).slice(-12);
    history.splice(0,history.length,...rows.filter(r=>unsettled(r)||recent.includes(r)));
  }
  async function check(keys,targets){
    if(!scope)return;
    const rows=await store.list(scope);
    signal.throwIfAborted();
    for(const target of targets.filter(Boolean)){
      if(!rows.some(r=>r.agentId===target.agentId&&r.owner===scope.owner&&
          r.status==='completed'&&r.messageId===target.messageId))throw missing();
    }
    for(const row of rows.filter(unsettled)){
      const reserved=ownershipKeys(proof.path,[{profile:row.profile,ownedFiles:row.files}]);
      if(reserved.some(a=>keys.some(b=>conflict(a,b))))
        throw new Notice('이전 위임이 끝났는지 확인되지 않아 같은 파일에 대한 작업을 보류했습니다. 원래 팀 리드에서 !mgwp agents 로 확인하세요.');
    }
  }
  function targets(){
    const map=new Map();
    if(!scope)return map;
    for(const row of history){
      if(row.agentId&&row.messageId&&row.status!=='unavailable')
        map.set('child-'+(map.size+1),row);
    }
    return map;
  }
  async function resolved(row){
    if(!scope)return false;
    const latest=(await store.list(scope)).find(r=>r.owner===scope.owner&&r.agentId===row.agentId);
    return !!latest&&!unsettled(latest);
  }
  return {save,reload,check,targets,scope,resolved};
}
