import { persistence } from './state.mjs';
import { randomUUID } from 'node:crypto';
import {chromePath} from './launcher.mjs';
import {discover,models,resolveModel} from './browser.mjs';
import { delegate, Notice } from './bridge.mjs';
import { parsePromptContent } from './transport.mjs';
import { bindPaseo } from './paseo-client.mjs';
import { createOrchestrator, isTeamCommand, isAgentsCommand, recentAgents } from './orchestrator.mjs';
import { router } from './projects.mjs';
import { permissionModes as modes, catalogModes, policyOptions, grantState } from './team-policy.mjs';

import {commands} from '../shared/commands.mjs';

function commandText(input){
  const name=input.name?.replace(/^\//,'');
  const match=commands.find(c=>c.name===name);
  if(!match||typeof input.arguments!=='string')throw new Notice('지원하지 않는 MGWP 명령입니다.');
  const args=input.arguments.trim();
  if(args&&!match.argumentHint)throw new Notice('이 명령은 추가 입력이 필요하지 않습니다.');
  if(!args&&match.argumentHint?.startsWith('<'))throw new Notice('/'+name+' '+match.argumentHint);
  return '!mgwp '+name.slice(5)+(args?' '+args:'');
}

// Restored composers may send slash commands as plain text.
function normalizeSlash(text){
  if(/^\/mgwp$/i.test(text))throw new Notice('명령을 선택하세요. 예: /mgwp-status, /mgwp-usage');
  const slash=/^\/mgwp[- \t]([a-z]+)(?:[ \t]+([\s\S]*))?$/i.exec(text);
  return slash?commandText({name:'mgwp-'+slash[1].toLowerCase(),arguments:slash[2]||''}):text;
}

function catalog(){
  const list=models();
  return {models:list,modes:catalogModes,thinkingOptions:list[0].thinkingOptions,
    defaultModel:'web',defaultMode:'auto',defaultThinkingOption:'default'};
}
function options(config,previous){
  const requested=config.model===undefined?previous?.model:config.model;
  const id=requested||'web';
  if(!/^[a-zA-Z0-9._:-]{1,512}$/.test(id))throw new Notice('잘못된 모델 ID입니다.');
  const target=resolveModel(id);
  const model=target?.id??id;
  const requestedLevel=config.thinkingOption===undefined&&model===previous?.model?previous.thinkingOption:config.thinkingOption;
  const thinkingOption=(!requestedLevel||requestedLevel==='default')?target?.defaultThinkingOptionId||'default':requestedLevel;
  if(typeof thinkingOption!=='string'||thinkingOption.length>96)throw new Notice('잘못된 사고 수준입니다.');
  const thinkingOptions=[...(target?.thinkingOptions||models()[0].thinkingOptions)];
  if(!thinkingOptions.some(o=>o.id===thinkingOption))thinkingOptions.push({id:thinkingOption,label:thinkingOption});
  const list=models();
  // A saved model may predate discovery. Preserve it until the actual menu can confirm it.
  if(!target)list.push({id:model,label:model+' · 웹 확인 필요',thinkingOptions});
  return {model,thinkingOption,models:list,modes,thinkingOptions,...policyOptions(config,previous)};
}
const teamLocal=text=>/^!mgwp\s+(?:agents|handoff|takeover|followup|revoke)(?:\s|$)/i.test(text);
export function profileText(prompt=''){
  return prompt.split(/\r?\n\s*\r?\n/).filter(p=>!/^\s*(When you end a turn, call .?(?:follow_)?needs_you.?.? once|Follow-up's actions do anything the developer can click|To wait for CI after pushing, call (?:follow_)?wait_for_checks)/.test(p)).join('\n\n').trim();
}
export function sidebar(text){
  if(!text.startsWith('Follow-up turn-end check:'))return null;
  const parts=text.split(/\r?\n\s*\r?\n/);
  const simple=parts.length===2 && /^Before you stop, call (?:follow_)?needs_you once with what the developer has to do next:/.test(parts[1]) && parts[1].endsWith("don't repeat your reply.");
  return simple?'nudge':'other';
}
// Paseo 0.21.1 adds a provenance record to prompts sent by another agent.
// Do not treat it as a permission grant or pass those IDs into a team plan.
function teamMessage(text){
  const at=text.lastIndexOf('\n\n<paseo-message kind="agent-message"');
  if(at<0||text.includes('\n',at+2))return text;
  const body=text.slice(0,at).trim();
  // Preserve unrelated local commands. A sender's title must never count
  // as a natural-language delegation request.
  if(body.startsWith('!')&&!teamLocal(body)&&!isTeamCommand(body))return text;
  const trailer=/^<paseo-message kind="agent-message" message-id="[^"<>\r\n]+" source-agent-id="[^"<>\r\n]+"(?: [a-z-]+="[^"<>\r\n]*")* length="(\d+)"\/>$/.exec(text.slice(at+2));
  if(!trailer||trailer[1]!==String(at))
    throw new Notice('Paseo 에이전트 메시지의 본문을 확인할 수 없어 전송하지 않았습니다.');
  return body;
}
const errorOf=e=>({message:e instanceof Notice?e.message:'MGWP 작업을 처리하지 못했습니다. 로컬 진단을 확인하세요.'});
// Serialize Chrome actions to avoid racing the same shared chat. A pending request may be canceled without waiting for the queue.
export function workQueue(){
  let active=false;
  const waiting=[];
  function drain(){
    if(active||!waiting.length)return;
    const entry=waiting.shift();
    entry.signal.removeEventListener('abort',entry.abort);
    active=true;
    Promise.resolve().then(()=>{
      entry.signal.throwIfAborted();
      return entry.run();
    }).then(entry.resolve,entry.reject).finally(()=>{active=false;drain();});
  }
  return (signal,run)=>new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    const entry={signal,run,resolve,reject,abort(){
      const at=waiting.indexOf(entry);
      if(at>=0)waiting.splice(at,1);
      reject(signal.reason);
    }};
    waiting.push(entry);
    signal.addEventListener('abort',entry.abort,{once:true});
    drain();
  });
}
export function register(server,negotiate,requireCaps,execute=delegate,deps={}) {
  const connections=new Set();
  const enqueue=workQueue();
  const refreshers=new Set();
  async function refreshCatalog(signal){
    const bounded=AbortSignal.any([signal,AbortSignal.timeout(16000)]);
    await enqueue(bounded,()=>discover(bounded)).catch(()=>{});
    for(const refresh of refreshers)refresh();
  }
  const paseo=deps.paseo??bindPaseo(server);
  const validateProject=deps.validateProject??router.validate;
  const runTurn=createOrchestrator({validateProject,authorizeProject:deps.authorizeProject,identifyProject:deps.identifyProject,runStore:deps.runStore});
  server.registerProvider({
    id:'mgwp', label:'MGWP',icon:'icon.svg',
    catalogRefresh:'background',description:'Gemini 웹 · 파일 편집, PowerShell 실행 및 Paseo 팀 위임',
    async status(){
      return chromePath()?{available:true}:{available:false,diagnostic:'Google Chrome 설치 또는 MGWP_CHROME_EXE 설정을 확인하세요.'};
    },
    async connect(request) {
      if(!request.versions.includes(1)) throw new Error('Provider protocol v1 required');
      const caps=negotiate(request.capabilities,['prompt.message','prompt.command','prompt.image','prompt.steer','session.configure','session.persistence','permission','request.cancel']);
      const listeners=new Set(), sessions=new Map(),queries=new Map();
      let closed=false;
      function emit(event){ if(!closed) for(const cb of listeners) cb(event); }
      function config(id,session){emit({type:'session.config',sessionId:id,config:session.opts});}
      function refresh(){
        for(const [id,s] of sessions){
          if(s.closing||s.controller)continue;
          const updated=options({},s.opts);
          if(JSON.stringify(updated)!==JSON.stringify(s.opts)){s.opts=updated;config(id,s);}
        }
      }
      refreshers.add(refresh);
      function prompt(sessionId,s,p) {
        const {clientMessageId,input}=p;

        const command=input.type==='command'&&caps.includes('prompt.command');
        if ((!command&&input.type!=='message')||p.outputSchema)
          throw new Notice('메시지 요청만 지원합니다. 구조화 출력은 사용할 수 없습니다.');
        const parsed=parsePromptContent(command?[{type:'text',text:commandText(input)}]:input.content);
        let text=normalizeSlash(teamMessage(parsed.text));
        let inlineBlocks=parsed.inlineBlocks;
        let rawAttachments=parsed.rawAttachments;
        let displayText=text===parsed.text?parsed.displayText:text;
        // Paseo can prepend a transcript to the first message after switching
        // providers. Only the new user message may select a team command.
        const marker='</chat-history-summary>';
        const end=text.startsWith('<chat-history-summary>')?text.lastIndexOf(marker):-1;
        if(end>=0){
          const direct=normalizeSlash(text.slice(end+marker.length).trim());
          if(direct){
            if(isTeamCommand(direct)||!/^!mgwp(?:\s|$)/i.test(direct)){
              // Past app mentions can activate a connected app in a direct turn.
              // Keep the current request and its attachments verbatim.
              const past=text.slice('<chat-history-summary>'.length,end).slice(-4000).toWellFormed();
              inlineBlocks=['Previous conversation (context only, older material may be omitted)\n'+past.replace(/[@＠]MGWP\b/gi,'[connected app]'),...inlineBlocks];
            }
            text=direct;
            displayText=direct;
          }
        }
        if(!text&&!inlineBlocks.length&&!rawAttachments.length) throw new Notice('요청을 입력하세요.');
        const hasAttachments=inlineBlocks.length>0||rawAttachments.length>0;
        if(!text){
          text='첨부된 자료를 분석해 주세요.';
          if(!displayText) displayText='[첨부 '+(inlineBlocks.length+rawAttachments.length)+'개]';
        }
        if(hasAttachments&&!isTeamCommand(text)&&/^!mgwp(?:\s|$)/i.test(text))
          throw new Notice('로컬 명령에는 파일이나 이미지를 첨부할 수 없습니다.');
        const follow=!hasAttachments?sidebar(text):null;
        const retry=!hasAttachments&&(text==='Retry the turn that failed. Pick up from the last step that finished.'||/^!mgwp\s+retry$/i.test(text));
        if(p.delivery==='steer'){
          const active=s.steering;
          if(!caps.includes('prompt.steer')||!active||!s.controller||s.controller.signal.aborted)
            throw new Notice('추가 지시를 받을 수 있는 진행 중인 작업이 없습니다.');
          const inspect=isAgentsCommand(text);
          if(hasAttachments||follow||retry||parsed.text!==text||/<(?:paseo-message|chat-history-summary)\b/i.test(text)||
            (!inspect&&(/^!mgwp\b/i.test(text)||active.local)))
            throw new Notice('추가 지시는 일반 텍스트로 보내세요. 첨부와 별도 명령은 작업 완료 후 사용할 수 있습니다.');
          if(!inspect&&active.text.length+text.length>16000)throw new Notice('추가 지시가 너무 깁니다. 내용을 줄여 주세요.');
          if(!inspect){
            active.text+=(active.text?'\n\n':'')+text;
            active.revision++;
          }
          const post=item=>emit({type:'timeline.item',sessionId,item:{id:randomUUID(),...item}});
          post({type:'user_message',text,clientMessageId});
          emit({type:'session.prompt_result',sessionId,clientMessageId,result:{type:'steer',turnId:active.turnId}});
          if(inspect)post({type:'assistant_message',text:recentAgents(s.history)});
          else{
            console.info('[MGWP]',active.turnId.slice(0,8),'steer.received',active.revision);
            post({type:'notification',level:'info',message:'추가 지시를 받았습니다. 진행 중인 작업의 다음 Gemini 요청에 반영합니다.'});
          }
          return;
        }
        if(s.controller&&isAgentsCommand(text)&&!s.closing){
          // An inspection must not replace the controller or finish the active turn.
          emit({type:'timeline.item',sessionId,item:{type:'user_message',id:randomUUID(),text,clientMessageId}});
          emit({type:'timeline.item',sessionId,item:{type:'assistant_message',id:randomUUID(),text:recentAgents(s.history)}});
          return emit({type:'session.prompt_result',sessionId,clientMessageId,result:{type:'completed'}});
        }
        if(s.controller&&!follow)throw new Notice('이 에이전트에 실행 중인 요청이 있습니다.');
        const turnId=randomUUID(), controller=new AbortController();
        const turn=(state,extra={})=>emit({type:'session.turn',sessionId,turnId,state,...extra});
        const item=data=>emit({type:'timeline.item',sessionId,item:data});
        const signal=controller.signal;
        const {model,mode:access,thinkingOption:level,providerOptions:{conversation:mode}}=s.opts;
        if(!follow)s.controller=controller;
        const candidate=s.retry;
        const restore=retry&&candidate&&candidate.model===model&&candidate.access===access&&candidate.mode===mode&&candidate.level===level&&Date.now()-candidate.time<900000;
        if(!follow&&(hasAttachments||!/^!mgwp\s+(?:agents|handoff|revoke|usage|last|status|clean|chats|find|doctor)\b/i.test(text)))s.retry=null;
        if(!follow&&!retry)item({type:'user_message',id:'u:'+turnId,text:displayText||text,clientMessageId});
        emit({type:'session.prompt_result',sessionId,clientMessageId,result:{type:'turn',turnId}});
        turn('started');
        if(follow){
          if(follow==='other')item({type:'assistant_message',id:'a:'+turnId,text:'Follow-up에 추가로 확인할 항목이 있습니다. 사이드바를 확인하세요. Gemini로 전달하지 않았습니다.'});
          turn('completed');
          return;
        }
        if(retry&&!restore){
          item({type:'assistant_message',id:'a:'+turnId,text:'이 세션에서 전송 전에 실패한 원래 질문을 확인할 수 없습니다. 복구 문구는 Gemini에 보내지 않았습니다. 이미 실행됐을 수 있으면 !mgwp last 로 확인하세요. 새로 요청하려면 원래 질문을 Paseo에 입력하세요.'});
          s.controller=null;
          turn('completed');return;
        }
        if(restore){
          text=candidate.text;
          inlineBlocks=candidate.inlineBlocks??[];
          rawAttachments=candidate.rawAttachments??[];
        }
        const steering=s.steering={turnId,revision:0,applied:0,text:'',
          local:/^!mgwp\b/i.test(text)&&!isTeamCommand(text),
          changed(){return this.applied!==this.revision;}};
        let dispatched=false,lastNotice='',webStarted=false;
        const team=isTeamCommand(text);
        const teamEvent=stage=>console.info('[MGWP]',turnId.slice(0,8),access,stage);
        if(team){
          teamEvent('team.received');
          notify((modes.find(m=>m.id===access)?.label??access)+' · 팀 요청을 접수했습니다.');
        }
        function canceled(){
          if(team){
            const stage=dispatched?'dispatched':webStarted?'web':'before_web';
            teamEvent('team.canceled.'+stage);
            if(!webStarted&&!s.closing)
              notify('Gemini 전송 전에 팀 요청이 취소됐습니다. 워커를 시작하지 않았습니다. 다시 시도하려면 요청을 한 번만 보내세요.');
          }
          turn('canceled');
        }
        function notify(message){
          if(!message||message===lastNotice)return;
          lastNotice=message;
          item({type:'notification',id:randomUUID(),level:'info',message});
        }
        // Web confirmations and MCP edits can overlap inside the same Chrome task.
        const approvals=workQueue();
        const finished=new AbortController();
        let approvalCount=0;
        const ask=async(request,{cancelOnDeny=true,approvalSignal=signal,onDisplay}={})=>{
          const lifetime=AbortSignal.any([signal,finished.signal,approvalSignal]);
          approvalCount++;
          try{
            return await approvals(lifetime,()=>{
              const deadline=onDisplay?.();
              return showApproval(request,cancelOnDeny,deadline?AbortSignal.any([lifetime,deadline]):lifetime);
            });
          }finally{approvalCount--;}
        };
        ask.queuesApprovals=true;
        const showApproval=(request,cancelOnDeny,approvalSignal)=>new Promise((resolve,reject)=>{
          approvalSignal.throwIfAborted();
          if(!caps.includes('permission'))return reject(new Notice('Paseo에서 확인 창을 표시하지 못했습니다. 작업을 진행하지 않았습니다.'));
          const id=randomUUID();
          function settle(ok,error){
            if(s.pending?.id!==id)return;
            clearTimeout(timer);
            s.pending=null;
            approvalSignal.removeEventListener('abort',abort);
            emit({type:'session.permission_resolved',sessionId,permissionId:id});
            if(error)reject(error);else resolve(ok);
          }
          const abort=()=>settle(false,approvalSignal.reason);
          const timer=setTimeout(()=>settle(false,new Notice('승인 대기가 만료되어 요청을 보내지 않았습니다.')),600000);
          s.pending={id,reply(response){
            const action=response?.selectedActionId;
            if(request.name==='mgwp_web_permission'){
              const choice=request.actions.find(a=>a.id===action&&a.behavior===response?.behavior);
              return settle(!response?.interrupt&&!response?.updatedInput&&!response?.updatedPermissions?choice?.id:null);
            }
            const strict=['mgwp_orchestrate','mgwp_takeover','mgwp_edit','mgwp_exec'].includes(request.name);
            const expected='remember';
            const allow=response?.behavior==='allow'&&(strict
              ?request.actions?.some(a=>a.id===action&&a.behavior==='allow')&&!response.updatedInput&&!response.updatedPermissions
              :!action||action===expected);
            settle(allow&&action==='scope'?'scope':allow);
            if(!allow&&cancelOnDeny)controller.abort();
          }};
          approvalSignal.addEventListener('abort',abort,{once:true});
          emit({type:'session.permission',sessionId,request:{...request,id}});
        });
        s.done=(async()=>{
          try{
            // All planning, tool and synthesis rounds share this turn.
            const onDispatch=confirmed=>{
              const first=!dispatched;
              dispatched=true;
              if(first&&confirmed)notify('Gemini에 전송했습니다. 답변을 기다리는 중입니다.');
            };
            const request={turnId,sessionId,pendingWork:()=>approvalCount>0||s.history.some(r=>!['completed','stopped'].includes(r.status)),agentId:s.client?.identity?.agentId??s.agentId,worker:s.worker||parsed.text.includes('<paseo-message kind="agent-message"'),onDispatch,cwd:s.cwd,pin:s.pin,model,mode,access,level,text,inlineBlocks,rawAttachments,
              explicitUser:!retry&&!hasAttachments&&text===parsed.text&&isTeamCommand(text)&&!/<(?:paseo-message|chat-history-summary)\b/i.test(text),
              steering,grants:s.grants,systemPrompt:s.systemPrompt,signal,ask,notify};
            const sendToWeb=(turn,proof)=>enqueue(signal,async()=>{
              if(proof)await validateProject(proof,signal);
              signal.throwIfAborted();
              webStarted=true;
              // A correction can arrive even during final browser cleanup.
              for(;;){
                signal.throwIfAborted();
                steering.applied=steering.revision;
                const answer=await execute(turn);
                signal.throwIfAborted();
                if(!steering.changed())return answer;
                turn={...turn,rawAttachments:[],continuation:true};
              }
            });
            const result=await runTurn({request,client:s.client,history:s.history,sendToWeb,canAsk:caps.includes('permission')});
            if(signal.aborted){ canceled(); return; }
            const updated=options({},s.opts);
            if(JSON.stringify(updated)!==JSON.stringify(s.opts)){s.opts=updated;config(sessionId,s);}
            for(const refresh of refreshers)refresh();
            item({type:'assistant_message',id:'a:'+turnId,text:result.text});
            turn('completed',{metrics:[{label:'MGWP',value:result.model+(result.needsInput?' · 확인 질문 대기':'')}]});
          }catch(e){
            if(!signal.aborted&&!dispatched&&!steering.revision&&!retry&&!/^!mgwp\b/i.test(text)&&text.length<=64000)
              s.retry={model,mode,access,level,text,inlineBlocks,rawAttachments,time:Date.now()};
            if(signal.aborted) canceled();
            else turn('failed',{error:errorOf(e)});
          }finally{
            s.steering=null;
            finished.abort();
            s.controller=null;
          }
        })();
      }
      async function dispatch(input) {
        const {type,sessionId,requestId}=input;
        if(type==='request.cancel'){queries.get(requestId)?.abort();return;}
        if(type==='catalog'){
          const query=new AbortController();
          queries.set(requestId,query);
          try{
            await refreshCatalog(query.signal);
            if(!query.signal.aborted)emit({type:'catalog',requestId,catalog:catalog()});
          }finally{queries.delete(requestId);}
          return;
        }
        if(type==='session.open') {
          if(sessions.has(sessionId)) throw new Notice('이미 열린 세션입니다.');
          const cfg=input.config;
          let state;
          if(cfg.persist || input.persistence!==undefined){
            if(!caps.includes('session.persistence'))throw new Notice('Paseo의 세션 복원 기능이 필요합니다.');
            try{ state=persistence(input.persistence); }
            catch{ throw new Notice('이 MGWP 에이전트의 복원 정보가 올바르지 않습니다.'); }
          }
          const s={agentId:cfg.agentId??randomUUID(),cwd:cfg.cwd,pin:state?{scope:state.data.id}:{},systemPrompt:profileText(cfg.systemPrompt||''),opts:options(cfg),
            worker:paseo.isWorker?.(cfg)===true,client:paseo.forSession(cfg),history:[],grants:grantState()};
          sessions.set(sessionId,s);
          emit({type:'session.opened',sessionId,requestId,cwd:s.cwd,capabilities:caps,restoration:'core',...(state?{persistence:state}:{})});
          if(caps.includes('prompt.command'))emit({type:'session.commands',sessionId,commands});
          config(sessionId,s);
          if(models().length===1)void refreshCatalog(AbortSignal.timeout(16000));
          return emit({type:'session.ready',sessionId,requestId});
        }
        const s=sessions.get(sessionId);
        if(!s) throw new Notice('활성 에이전트를 찾지 못했습니다.');
        if(s.closing) throw new Notice('종료 중인 에이전트입니다.');
        switch(type) {
          case 'session.permission':
            if(s.pending?.id===input.permissionId)s.pending.reply(input.response);
            return;
          case 'session.prompt': return prompt(sessionId,s,input.prompt);
          case 'session.configure':
            if(s.controller) throw new Notice('현재 요청이 끝난 후 변경하세요.');
            s.opts=options(input.changes,s.opts);
            s.grants.clear();
            delete s.pin.context;
            config(sessionId,s);
            break;
          case 'session.interrupt':
          case 'session.close':
            if(type==='session.close') s.closing=true;
            s.controller?.abort();
            await s.done;
            if(type==='session.close'){
              sessions.delete(sessionId);
              emit({type:'session.closed',sessionId});
            }
            break;
          default: throw new Notice('지원하지 않는 작업입니다.');
        }
        if(requestId)emit({type:'request.completed',requestId});
      }
      const conn={
        version:1,capabilities:caps,
        onEvent(cb){listeners.add(cb);return ()=>listeners.delete(cb);},
        async send(input){
          if(closed)throw new Error('Provider closed');
          requireCaps(caps,input);
          queueMicrotask(()=>{
            if(!closed)void dispatch(input).catch(e=>{
              const error=errorOf(e);
              if(input.type==='session.prompt')emit({type:'session.prompt_result',sessionId:input.sessionId,
                clientMessageId:input.prompt.clientMessageId,result:{type:'failed',error}});
              else if(input.requestId)emit({type:'request.failed',requestId:input.requestId,error});
              else if(input.sessionId)emit({type:'session.runtime_failed',sessionId:input.sessionId,error});
            });
          });
        },
        async close(){
          closed=true;
          refreshers.delete(refresh);
          for(const q of queries.values())q.abort();
          for(const s of sessions.values())s.controller?.abort();
          await Promise.allSettled([...sessions.values()].map(s=>s.done));
          listeners.clear();sessions.clear();connections.delete(conn);
        }
      };
      connections.add(conn);
      return conn;
    }
  });
  return async ()=>{
    await Promise.allSettled([...connections].map(c=>c.close()));
    paseo.close();
  };
}
