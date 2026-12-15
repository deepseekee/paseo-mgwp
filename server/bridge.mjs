import {randomUUID} from 'node:crypto';
import {Notice,ensureChrome,windowAction,describeChrome,control,instance,chatOK} from './launcher.mjs';
import {currentRoute,selected,accountPrefix,scopedTurn,cleanupIdleTabs,formatCleanupReport} from './routes.mjs';
import {guardDecision} from './approval.mjs';
import {resolveAttachments} from './transport.mjs';
import {discover,evaluate} from './browser.mjs';
import {composer,sendMessage} from './sender.mjs';
import {router,same} from './projects.mjs';
import {history} from './reports.mjs';
import {openWorkspace,startMcp,checkMcp} from './mcp.mjs';
import {finishTask,transferFor} from './context.mjs';
import {buildPrompt,scopeOf,settings,toolLimit} from './prompts.mjs';
import {quotaText} from './quota.mjs';
import {record,usageText} from './prompt-usage.mjs';
import {toolResponse} from './workspace.mjs';

export {Notice};
const stop=message=>{throw new Notice(message);};
const local=text=>({text,model:'MGWP'});
const fence=String.fromCharCode(96).repeat(3);

// Match only complete fallback replies, never excerpts, refusals or tool output.
function failedReply(result){
  if(result.code)return false;
  const text=result.text.trim().replace(/\s+/g,' ');
  return /^(?:죄송합니다[.!]? )?(?:요청을 처리하는 데 어려움이 있습니다|문제가 발생했습니다|오류가 발생한 것 같습니다)[.!]?(?: (?:대신 )?(?:다른 (?:것|작업)을 도와드릴까요\?|요청을 다시 시도해 주세요[.!]?))?$/.test(text)||
    /^(?:Sorry[,!.]? )?Something went wrong[.!]?(?: Please try again[.!]?)?$/i.test(text)||
    /^I seem to be encountering an error\. Can I try something else for you\?$/i.test(text)||
    /^I encountered an error doing what you asked\. Could you try again\?$/i.test(text)||
    /^I['’]m having a hard time fulfilling your request\. Can I help you with something else instead\?$/i.test(text);
}

function unavailableMcp(req,session,result){
  if(session.approvalSeen||result.code||result.recovered||
    req.teamInstructions||req.worker||session.history.length)return false;
  const task=req.text,answer=result.text.trim().replace(/[*`]/g,'').replace(/\s+/g,' ');
  const apply=/반영해|수정해|수정하고|고쳐줘|추가해/.test(task);
  if((!apply&&/방법/.test(task))||/설명|인용|하지\s*마|하지\s*말|[?？]|\b(?:why|how|explain|don't|do not)\b/i.test(task))return false;
  const write=apply||/create_file|edit_file|만들|생성|수정|작성|\b(?:create|edit|write|modify)\b/i.test(task);
  if(session.mcpCalled&&(!write||!session.mcpReads||session.mcpReads!==session.mcpCalls))return false;
  if(write&&!session.coding)return false;
  if(!/(?:list_project|(?:read|create|edit)_file|search_project)|(?:파일|프로젝트|폴더|\.\w+\b|\bfiles?\b)/i.test(task)||
    !write&&!/list_project|read_file|search_project|목록|읽|검색|\b(?:list|read|search)\b/i.test(task))return false;
  if(answer.length>1200||result.text.includes(fence)||/거절|거부|취소|권한|정책|금지|denied|declined|refused|permission|policy|cancelled|do not retry/i.test(answer))return false;
  return /(?:MGWP|도구|MCP|list_project|(?:read|create|edit)_file|search_project).{0,65}(?:(?:사용|호출|이용|연결|접근)할\s*수\s*없|사용\s*불가|연결되지\s*않|제공되지\s*않)/i.test(answer.slice(0,260))||
    /(?:MGWP|MCP|tool|list_project|(?:read|create|edit)_file|search_project).{0,50}(?:unavailable|not available|not connected)|(?:cannot|can't|unable to|don't have access to).{0,45}(?:MGWP|MCP|tool|list_project|(?:read|create|edit)_file|search_project)/i.test(answer.slice(0,260));
}

// Only an entire reply can be a control block. Preserve the exact JSON for
// downstream duplicate-key, nonce, profile and path checks.
function controlBlock(result,team){
  const raw=result.text.trim();
  if(raw.startsWith(fence+'mgwp-files')||raw.startsWith(fence+'mgwp-actions'))return raw;
  const plain=raw.startsWith(fence+'\n')&&raw.endsWith('\n'+fence)?raw.slice(4,-4).trim():raw;
  const body=result.code??plain;
  if(!body.startsWith('{')||!body.endsWith('}')||Buffer.byteLength(body)>32768)return null;
  let obj;
  try{obj=JSON.parse(body);}catch{return null;}
  if(!Array.isArray(obj.actions)||typeof obj.nonce!=='string')return null;
  const type=obj.version===1?'actions':'files';
  if(type==='actions'&&!team)return null;
  return fence+'mgwp-'+type+'\n'+body+'\n'+fence;
}

async function localCommand(cmd,signal){
  if(/^!mgwp\s+mcp$/i.test(cmd))return local(await startMcp());
  if(/^!mgwp\s+clean$/i.test(cmd))return local(formatCleanupReport(await cleanupIdleTabs(signal,{manual:true})));
  if(/^!mgwp\s+(?:status|doctor)$/i.test(cmd))return local(await describeChrome(signal));
  if(/^!mgwp\s+(?:models|doctor\s+(?:--)?web)$/i.test(cmd)){
    const current=await instance(signal);
    if(!current)await ensureChrome(null,signal);
    if(current&&!current.mode)stop('전용 Chrome 연결을 확인하세요.');
    const list=await discover(signal,true);
    if(list.length===1)stop('로그인한 전용 Gemini 탭에서 모델 메뉴를 찾을 수 없습니다.');
    const active=list[0];
    return local('**Gemini 웹 메뉴** · '+active.label+'\n'+list.slice(1).map(m=>{
      const levels=m.thinkingOptions.map(o=>o.id===m.defaultThinkingOptionId?'**'+o.label+'**':o.label);
      return '- '+m.label+' · '+levels.join(' / ');
    }).join('\n'));
  }
  return null;
}

export function delegate(req){
  return scopedTurn(async()=>{
    const {signal,pin,cwd,mode,notify}=req;
    const cmd=req.text.trim();
    const flags=settings();
    if(/^!mgwp\s+usage$/i.test(cmd))return local(await quotaText()+'\n\n'+(flags.monitor?usageText(pin):'로컬 사용량 측정이 꺼져 있습니다.'));
    if(/^!mgwp(?:\s|$)/i.test(cmd)){
      const answer=await localCommand(cmd,signal);
      if(answer)return answer;
      if(!/^!mgwp\s+(?:last|chats|pin|find)\b/i.test(cmd))stop('지원하지 않는 명령입니다. !mgwp models, status, usage, clean, agents, last, chats, find, pin, team 명령을 사용할 수 있습니다.');
    }
    if(pin.folder&&!same(pin.folder,cwd))stop('다른 프로젝트의 대화를 재사용할 수 없습니다.');
    const proof=await router.authorize(cwd,signal,(...args)=>{
      delete pin.context;
      return req.ask?.(...args);
    });
    if(pin.projectId&&pin.projectId!==proof.id){
      delete pin.context;
      delete pin.local;
      delete pin.turnUrl;
    }
    pin.projectId=proof.id;
    const validate=()=>router.validate(proof,signal);
    req.onProject?.(proof);
    pin.folder=cwd;
    const log=await history(proof,pin,mode);
    if(/^!mgwp\s+(?:last|chats|pin|find)\b/i.test(cmd))return local(await log.command(cmd));
    const staged=await resolveAttachments(req.rawAttachments,cwd,signal);
    // Only internal stage names and elapsed time. Never log prompts, keys or paths.
    const traceId=randomUUID().slice(0,8),start=Date.now();
    const trace=stage=>console.info('[MGWP]',traceId,Date.now()-start+'ms',stage);
    const session={req,trace,commands:new Set(),coding:!req.teamInstructions&&['auto','auto-delegate'].includes(req.access),history:[]};
    try{
      await guardDecision(windowAction,signal);
      const url=mode==='fresh'&&pin.turn===req.turnId?pin.turnUrl:log.url;
      await ensureChrome(url||null,signal);
      const scope=scopeOf(req,proof,flags);
      let transfer=flags.adaptive&&transferFor(pin.context,req,url,scope,384000);
      if(transfer){
        const page=await selected(signal);
        const ok=page.url===url&&page.id===pin.context.tab&&currentRoute().browser?.address===pin.context.browser&&
          await evaluate(page,composer,{op:'continuity',marker:pin.context.marker},signal);
        if(ok!==true||req.pendingWork?.()!==false)transfer=null;
        else{
          await validate();
          await ensureChrome(null,signal);
          if(currentRoute().browser?.address!==pin.context.browser||accountPrefix((await selected(signal)).url)!==accountPrefix(url))stop('다른 계정으로 인계하지 않았습니다.');
          notify('긴 대화의 작업 요약을 새 Gemini 대화에 이어 보냅니다.');
        }
      }
      const limit=toolLimit(session);
      const notes=transfer||(flags.adaptive&&transferFor(pin.context,req,url,scope,0));
      let retry=false,expected,browser;
      let context=null,round=0,continuing=req.continuation;
      for(;;){
        const nonce=round<limit?randomUUID():null;
        const lease=nonce?await openWorkspace(proof,session):null;
        let result;
        try{
          let frame;
          const render=async live=>{
            const model=live.expected;
            if(retry){
              if(!model?.active||model.active!==expected.active||model.selectedId!==expected.selectedId||
                model.effort!==expected.effort)stop('모델 또는 사고 수준이 달라 재전송하지 않았습니다.');
            }else{
              expected=model;
              browser=currentRoute().browser?.address;
            }
            // Snapshot at render time, after Chrome setup and before any async prompt work.
            const steering=req.steering;
            if(steering)steering.applied=steering.revision;
            frame=await buildPrompt({req,steerText:steering?.text,proof,session,staged,context,nonce,key:lease?.key,flags,transfer,round,
              browser:currentRoute().browser?.address},live);
            return frame.text;
          };
          const onDispatch=confirmed=>{
            delete pin.context;
            if(confirmed&&req.steering?.applied)trace('steer.sent.'+req.steering.applied);
            if(frame.usage)record(pin,frame.usage,confirmed);
            req.onDispatch?.(confirmed);
          };
          result=await sendMessage({...req,onDispatch,trace},render,round||continuing?[]:staged.nativeFiles,validate,{
            mentionMGWP:!!lease,workspace:lease?.key,onApproval:()=>{session.approvalSeen=true;}
          });
          frame.commit(result);
          transfer=null;
        }finally{await lease?.close();}
        signal.throwIfAborted();
        let missed=false;
        if(!req.steering?.changed()&&!round&&unavailableMcp(req,session,result)){
          const status=await checkMcp(signal);
          signal.throwIfAborted();
          const reads=session.mcpReads||0;
          trace((reads?'mcp.read_only.':'mcp.no_call.')+status);
          const diagnostic=status==='ready'?(reads?'프로젝트 조회 '+reads+'회가 성공했지만 파일 변경 요청은 도착하지 않았습니다.':'로컬 MCP 도구 5개를 확인했지만 이번 요청의 도구 호출은 도착하지 않았습니다.'):
            status==='missing'?'로컬 MCP 도구 목록에 필요한 도구가 누락됐습니다.':'로컬 MCP 서버에서 도구 목록을 확인하지 못했습니다.';
          if(!reads&&status==='ready'&&!retry)missed=true;
          else{
            result.text='**MGWP 확인** · '+(retry?'한 번 재시도했습니다. ':'')+diagnostic+'\n\n'+(result.markdown||result.text);
            result.markdown=null;
          }
        }
        if(result.recovered){
          delete pin.context;
          notify('같은 Gemini 대화에서 답변을 복구했습니다. 복구한 내용은 표시만 합니다.');
        }else if(!req.steering?.changed()&&(missed||failedReply(result))){
          trace(missed?'mcp.no_call.retry_check':'reply.fallback');
          if(retry)stop('Gemini가 재시도 후에도 정상적으로 응답하지 않았습니다.\n'+result.text);
          // A completed tool call, upload or delegation must never be replayed.
          if(round||session.approvalSeen||session.mcpCalled||session.history.length||req.teamInstructions||req.worker||
            req.rawAttachments?.length||staged.nativeFiles.length||req.pendingWork?.()||
            !chatOK(result.url)||!expected?.active||!browser)
            stop((missed?'로컬 MCP 도구는 확인됐지만 호출이 도착하지 않았습니다.':'Gemini 비정상 응답을 감지했습니다.')+' 자동 재시도하지 않았습니다.\n'+result.text);
          retry=true;
          session.retryMcp=missed;
          if(notes&&pin.context?.summary===notes&&!pin.context.noTransfer)transfer=notes;
          delete pin.context;
          delete session.versions;
          await validate();
          notify(missed?'로컬 MCP 도구는 확인됐지만 호출이 도착하지 않아 새 Gemini 대화에서 한 번 재시도합니다.':'⚠️ Gemini 비정상 응답을 감지했습니다.\n🔄 재시도합니다. (1/1)');
          await ensureChrome(null,signal);
          if(currentRoute().browser?.address!==browser||
            accountPrefix((await selected(signal)).url)!==accountPrefix(result.url))
            stop('브라우저 또는 계정이 달라 재전송하지 않았습니다.');
          continue;
        }
        if(mode==='fresh'&&chatOK(result.url)){
          pin.turn=req.turnId;
          pin.turnUrl=result.url;
        }
        try{await log.remember(result.url);}
        catch{notify('대화 연결을 저장하지 못했습니다.');}
        if(req.steering?.changed()){
          if(!chatOK(result.url)||result.recovered)stop('같은 Gemini 대화를 확인하지 못해 추가 지시를 전달하지 않았습니다.');
          trace('steer.revise');
          continuing=true;
          continue;
        }
        const block=result.recovered?null:controlBlock(result,req.teamInstructions);
        if(block?.startsWith(fence+'mgwp-files')){
          if(!nonce||!chatOK(result.url))stop('도구 요청 한도에 도달했거나 새 대화 주소를 확인하지 못했습니다.');
          if(!req.teamInstructions)notify('로컬 도구 요청 '+(round+1)+'회차 · 승인 범위를 확인하고 있습니다.');
          context=await toolResponse(block,nonce,proof,signal,session);
          if(!context)stop('Gemini의 도구 요청을 읽지 못했습니다.');
          round++;
          continue;
        }
        if(req.teamInstructions&&block?.startsWith(fence+'mgwp-actions')){
          return {...result,text:block,actionText:block};
        }
        // Never replay an ambiguous tool reply. Rebootstrap on the next request.
        if(/^(?:\x60{3}(?:json|mgwp-\w+)\s*)?\{[\s\S]{0,512}"(?:nonce|actions)"\s*:/.test(result.code??result.text.trim())||
          /^(?:I (?:lost|forgot|no longer have) (?:the )?(?:instructions|tool protocol)|MGWP_RESET)\b/i.test(result.text)||
          /^(?:이전 |기존 )?(?:도구 호출 형식|지침|도구 프로토콜)을?\s*(?:잊|분실|확인할 수 없|기억하지 못)/.test(result.text))
          delete pin.context;
        if(pin.context&&flags.adaptive)finishTask(pin.context,req,session.history,result.text);
        if(result.markdown)result.text=result.markdown;
        if(session.history.length)result.text+='\n\n**MGWP 작업 기록**\n'+session.history.map(line=>'- '+line).join('\n');
        try{await log.append(result);}
        catch{notify('답변은 받았지만 로컬 기록을 저장하지 못했습니다.');}
        await cleanupIdleTabs(signal,{protectedUrls:new Set([result.url])}).catch(()=>{});
        return {model:result.model,text:result.text,actionText:null};
      }
    }catch(error){
      delete pin.context;
      if(session.history.length&&!signal.aborted)throw new Notice((error instanceof Notice?error.message:'요청 중단')+'\n이미 실행한 작업\n'+session.history.join('\n'));
      throw error;
    }finally{await staged.cleanup().catch(()=>{});}
  });
}
