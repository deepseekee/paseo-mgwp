import {mock,test} from 'node:test';
import assert from 'node:assert/strict';
import * as routes from '../server/routes.mjs';
import * as launcher from '../server/launcher.mjs';
import * as projects from '../server/projects.mjs';
import * as workspace from '../server/workspace.mjs';
if(!mock.module){
  test.skip('Retry integration tests require node --experimental-test-module-mocks --test');
}else{
let pages,seq,requests,notices,stored,active,change,tools,url,wrongAccount,called;
const root='https://gemini.google.com/app';
const fail='요청을 처리하는 데 어려움이 있습니다. 대신 다른 것을 도와드릴까요?';
const setup=(...steps)=>{
  pages=[];seq=steps;requests=[];notices=[];stored=[];active=null;change=false;tools=0;url=null;wrongAccount=false;called=false;
  return {signal:AbortSignal.timeout(5000),pin:{},cwd:process.cwd(),agentId:'agent',sessionId:'s',turnId:'1',text:'README.md 수정',access:'auto',model:'neon',level:'medium',mode:'auto',pendingWork:()=>false,notify:t=>notices.push(t)};
};
const stub=(file,exports)=>mock.module('../server/'+file+'.mjs',{exports});
const io={who:async()=>({address:'local',mode:'headless'}),read:async()=>pages,open:async url=>{
  active={id:String(pages.length+1).repeat(32),url};pages.push(active);return active.id;
}};
stub('launcher',{...launcher,windowAction:async()=>false,ensureChrome:(url,s)=>routes.bindTab(url,false,s,io)});
stub('projects',{...projects,router:{authorize:async path=>({id:'id',path}),validate:async()=>{}}});
stub('routes',{...routes,selected:async s=>wrongAccount?{url:'https://gemini.google.com/u/1/app'}:routes.selected(s,io),cleanupIdleTabs:async()=>{}});
stub('reports',{history:async()=>({url,remember:u=>url=u,append:r=>stored.push(r.text)})});
stub('workspace',{...workspace,toolResponse:async(b,n,p,s,session)=>{
  tools++;session.actions=[{op:'exec'}];session.history.push('PowerShell · 0');return '{}'}});
let status='ready',approval=false;
stub('mcp',{startMcp(){},checkMcp:async()=>status,openWorkspace:async(p,session)=>({key:'key'+requests.length,close:async()=>{
  if(called)session.mcpCalled=true;
  if(typeof called==='object')Object.assign(session,called);
}})});
stub('sender',{composer(){},sendMessage:async(req,render,files,validate,options)=>{
  if(approval)options.onApproval();
  const expected={active:change&&requests.length?'other':'neon',selectedId:'neon',effort:'medium'};
  const msg=await render({page:{...active},expected,marker:'turn'+requests.length,matches:async()=>true});
  requests.push([req.model,req.level,msg,options.mentionMGWP]);req.onDispatch(true);
  active.url=root+'/chat'+pages.length;await routes.selected(req.signal,io,true);routes.confirmChat(active.url);
  const reply=seq.shift();
  return {url:active.url,text:typeof reply==='function'?reply(msg):reply,model:'neon'};
}});
const {delegate}=await import('../server/bridge.mjs');
test('steer discards stale actions and incorporates updates in the same chat',async()=>{
  const steering={revision:0,applied:0,text:'',changed(){return this.applied!==this.revision;}};
  const req=setup(()=>{
    steering.text='수정하지 말고 설명만 해 줘.';
    steering.revision++;
    return '```mgwp-files\n{"nonce":"old","actions":[{"op":"exec","command":"echo stale"}]}\n```';
  },'revised');
  assert.equal((await delegate({...req,steering})).text,'revised');
  assert.equal(tools,0);
  assert.equal(pages.length,1);
  assert.equal(requests.length,2);
  assert.ok(requests[1][2].includes(steering.text));
  assert.deepEqual(stored,['revised']);
});
const english=['I seem to be encountering an error. Can I try something else for you?', 'I encountered an error doing what you asked. Could you try again?'];
english.push("I'm having a hard time fulfilling your request. Can I help you with something else instead?");
for(const error of [...english,fail,'죄송합니다. 문제가 발생했습니다. 요청을 다시 시도해 주세요.','오류가 발생한 것 같습니다. 다른 작업을 도와드릴까요?','Something went wrong. Please try again.']){
 test(error,async()=>{const req=setup(error,'ok');assert.equal((await delegate(req)).text,'ok');assert.equal(pages.length,2);assert.deepEqual(stored,['ok']);assert.deepEqual(notices,['⚠️ Gemini 비정상 응답을 감지했습니다.\n🔄 재시도합니다. (1/1)']);assert.equal(requests.length,2);for(const [m,l,t] of requests){assert.equal(m,'neon');assert.equal(l,'medium');assert.ok(t.includes(req.text))}});
}
test('notes',async()=>{const req=setup('previous answer',fail,'ok');await delegate(req);req.turnId='2';req.text='continue';await delegate(req);assert.ok(requests[2][2].includes('previous answer'));assert.ok(!requests[2][2].includes(fail))});
test('limit',async()=>{await assert.rejects(delegate(setup(fail,fail)),/재시도 후/);assert.equal(requests.length,2);assert.equal(stored.length,0)});
test('wrong model',async()=>{const req=setup(fail);change=true;await assert.rejects(delegate(req),/사고 수준/);assert.equal(requests.length,1)});
test('wrong account',async()=>{const req=setup(fail);wrongAccount=true;await assert.rejects(delegate(req),/계정/);assert.equal(requests.length,1)});
test('normal refusal & excerpt',async()=>{for(const answer of ['권한이 없습니다.',fail+' 이 문구입니다.','정상']){await delegate(setup(answer));assert.equal(requests.length,1)}});
test('no repeated tool',async()=>{const req=setup('```mgwp-files\n{}\n```',fail);await assert.rejects(delegate(req),/이미 실행한 작업/);assert.equal(tools,1);assert.equal(pages.length,1)});
test('MCP activity',async()=>{const req=setup(english[1]);called=true;await assert.rejects(delegate(req),/자동 재시도하지/);assert.equal(requests.length,1)});
{
  const unavailable='현재 환경에서 MGWP의 `create_file` 도구를 사용할 수 없어 파일을 생성하지 못했습니다.';
  const task=()=>({...setup(unavailable,'ok'),text:'MGWP의 create_file을 호출해서 demo.txt 파일을 만들어.'});
  const blocked='현재 세션에서 프로젝트 도구(`list_project`, `read_file`, `search_project`, `edit_file`)를 사용할 수 없어 프로젝트 파일을 읽거나 수정할 수 없습니다. 변경된 내용은 없습니다.';
  function docs(second='ok'){
    const req=setup(blocked,second);
    req.text='현재 프로젝트에서 README 파일을 먼저 읽어봐. Gemini MCP 등록하는 방법과 Tailscale, ngrok 설치 방법을 README 맨 앞에 반영해. 오타도 수정하고 필요한 부분만 수정해.';
    called={mcpCalls:5,mcpReads:5};
    return req;
  }
  test('MCP reads without a write never switch transports',async()=>{
    assert.match((await delegate(docs())).text,/조회 5회가 성공/);
    assert.equal(requests.length,1);
    assert.equal(requests[0][3],true);
  });
  test('never continue after write attempt, error, approval, pending work or refusal',async()=>{
    for(const kind of ['attempt','approval','pending','refusal','readonly','question','only']){
      const req=docs();
      approval=kind==='approval';
      if(kind==='attempt')called.mcpCalls++;
      if(kind==='only')req.text+=' MCP로만 작업해';
      if(kind==='pending')req.pendingWork=()=>true;
      if(kind==='refusal')seq[0]+=' 승인이 거절됐습니다.';
      if(kind==='readonly')req.access='read-only';
      if(kind==='question')req.text='README 파일 수정 방법을 알려줘';
      await delegate(req);
      assert.equal(requests.length,1,kind);
    }
  });
  test('reject file actions embedded in replies',async()=>{
    for(const action of [{op:'list',path:'.'},{op:'read',path:'README.md'},{op:'search',path:'.',query:'test'},
      {op:'edit',path:'README.md',before:'old',after:'new'},{op:'create',path:'demo.txt',content:'test'}]){
      const block='\x60\x60\x60mgwp-files\n'+JSON.stringify({nonce:'n',actions:[action]})+'\n\x60\x60\x60';
      await assert.rejects(workspace.toolResponse(block,'n',{},AbortSignal.timeout(500),{coding:true}),/MCP/);
    }
  });
  test('missing call retries once with fresh workspace and explicit instructions',async()=>{
    assert.equal((await delegate(task())).text,'ok');
    assert.equal(requests.length,2);
    assert.match(requests[1][2],/No tool call reached/);
    assert.match(requests[1][2],/key1/);
    assert.doesNotMatch(requests[1][2],/key0/);
    assert.equal(pages.length,2);
  });
  test('second miss reports local evidence',async()=>{
    const req=task();seq[1]='The create_file tool is unavailable.';
    assert.match((await delegate(req)).text,/재시도했습니다.*호출은 도착하지/);
    assert.equal(requests.length,2);
  });
  test('no replay after activity, approval, refusal, question or read-only write',async()=>{
    for(const kind of ['called','approval','refusal','question','readonly']){
      const req=task();called=kind==='called';approval=kind==='approval';
      if(kind==='refusal')seq[0]+=' 승인이 거절됐습니다.';
      if(kind==='question')req.text='create_file 사용 방법은?';
      if(kind==='readonly')req.access='read-only';
      await delegate(req);assert.equal(requests.length,1,kind);
    }
  });
  test('failed probe or missing registration stops retry',async()=>{
    for(status of ['offline','missing']){
      assert.match((await delegate(task())).text,status==='offline'?/확인하지 못했/:/누락/);
      assert.equal(requests.length,1);
    }
    status='ready';
  });
}
}
