import {digest} from './team-policy.mjs';
import {redact} from './workspace.mjs';

// Store fingerprints of filtered ranges, never a copy of the source. A reference
// always names a complete range or an explicit splice, never another "same".
function compactRow(cache,action,row,turn){
  if(row.error||!action||!row.items)return row;
  const {op,path,start=1,end,query,full}=action;
  const key=digest([op,path,start,end,query]);
  const previous=cache.get(key);
  const hash=digest(row);
  const out={op,path,...(row.truncated?{truncated:true}:{})};
  if(op==='read')out.start=start;
  // If Gemini immediately asks twice, it probably cannot use the reference.
  if(!full&&previous?.hash===hash&&previous.referred!==turn){
    previous.referred=turn;
    return {...out,unchanged:previous.ref};
  }
  const lines=op==='read'?row.items.map(([,line])=>line):null;
  const hashes=lines?.map(digest);
  const ref=hash.slice(0,16);
  const current={ref,hash,hashes};
  cache.delete(key);
  cache.set(key,current);
  if(cache.size>64)cache.delete(cache.keys().next().value);
  if(!lines)return {...out,ref,items:row.items};
  const complete={...out,ref,lines};
  if(full||!previous||previous.hash===hash)return complete;
  let prefix=0,suffix=0;
  const old=previous.hashes;
  while(prefix<Math.min(old.length,hashes.length)&&old[prefix]===hashes[prefix])prefix++;
  while(suffix<Math.min(old.length,hashes.length)-prefix&&old.at(-1-suffix)===hashes.at(-1-suffix))suffix++;
  const patch={...out,ref,base:previous.ref,at:start+prefix,remove:old.length-prefix-suffix,
    insert:lines.slice(prefix,lines.length-suffix)};
  if(Buffer.byteLength(JSON.stringify(patch))>=Buffer.byteLength(JSON.stringify(complete)))return complete;
  current.referred=turn;
  return patch;
}
export function compactResult(raw,actions,state,turn,session={}){
  const replay=session.replay;
  delete session.replay;
  if(actions[0]?.op==='help'&&actions[0].tool==='output'&&replay)return replay;
  const value=JSON.parse(raw);
  if(value.results){
    return JSON.stringify({...(value.truncated?{truncated:true}:{}),
      results:value.results.map((row,i)=>compactRow(state.ranges,actions[i],row,turn))});
  }
  const {note,...result}=value;
  if(result.command){
    const hash=digest(result.command);
    if(hash===state.commandHash&&JSON.stringify(result.command).length>160){
      session.replay=raw;
      result.command={unchanged:hash.slice(0,16),exitCode:result.command.exitCode,timedOut:result.command.timedOut};
      state.commandHash=null;
    }else{
      state.commandHash=hash;
      result.ref=hash.slice(0,16);
    }
  }
  return JSON.stringify(result);
}

// Extractive summaries only. No model round, tool payload, attachment, takeover
// document, or model-generated instruction is replayed as a new user request.
const clip=(s,n)=>s.length<=n?s:(s.slice(0,n/2)+' … '+s.slice(-n/2)).toWellFormed();
export function finishTask(state,req,history,answer){
  if(state.noTransfer)return;
  if(req.teamInstructions||req.worker||req.inlineBlocks?.length||req.rawAttachments?.length){
    state.noTransfer=true;
    return;
  }
  const goal=redact(req.text);
  if(goal!==req.text||goal.length>4000){state.noTransfer=true;return;}
  const text=redact(answer);
  const lines=text.split(/\r?\n/);
  const select=re=>clip(lines.filter(l=>re.test(l)).join('\n'),600);
  const task={requirements:clip(goal,4000),reported:clip(text,900),
    changed:history.filter(s=>!s.startsWith('PowerShell · ')),
    verification:[...history.filter(s=>s.startsWith('PowerShell · ')),select(/test|pass|fail|check|검증|테스트|통과|실패/i)].filter(Boolean),
    unresolved:select(/risk|issue|block|unresolved|pending|미해결|제약|남은|위험|실패/i),
    next:select(/next|follow.up|todo|다음|예정|해야/i)};
  const summary=state.summary??={tasks:[],completed:0};
  summary.completed++;
  if(summary.tasks.at(-1)?.requirements===task.requirements){
    const prev=summary.tasks.pop();
    for(const key of ['verification','changed'])task[key]=[...new Set([...prev[key],...task[key]])];
    for(const key of ['unresolved','next'])task[key]||=prev[key];
  }
  summary.tasks.push(task);
  // Keep all constraints and evidence. Compress older outcome details first.
  if(summary.tasks.length>3){
    const old=summary.tasks.at(-4);
    old.reported=clip(old.reported,200);
  }
  if(Buffer.byteLength(JSON.stringify(summary))>24000){
    state.noTransfer=true;
    delete state.summary;
  }
}
export function transferFor(state,req,url,scope,limit){
  if(!req.sessionId||!req.agentId||!state?.summary||state.noTransfer||state.volume<limit||state.url!==url||state.scope!==scope||
    state.turn===req.turnId||req.mode!=='auto'||req.worker||req.teamInstructions||
    req.inlineBlocks?.length||req.rawAttachments?.length||req.signal.aborted||
    req.pendingWork?.()!==false||Buffer.byteLength(req.text)+Buffer.byteLength(req.systemPrompt||'')>80000)return null;
  return state.summary;
}
