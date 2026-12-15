import {mock,test} from 'node:test';
import assert from 'node:assert/strict';
import * as browser from '../server/browser.mjs';

if(!mock.module){
  test.skip('Run with --experimental-test-module-mocks for provider approval tests');
}else{
  const exports={...browser,discover:async()=>[]};
  mock.module('../server/browser.mjs',Number(process.versions.node.split('.')[0])>=26?{exports}:{namedExports:exports});
  const {register}=await import('../server/provider.mjs');
  for(const plain of [true,false,"switch"])test('MGWP slash dispatch plain='+plain,{timeout:4000},async t=>{
    let provider;
    const events=[],called=Promise.withResolvers();
    register({registerProvider:p=>provider=p},(caps,list)=>caps.filter(c=>list.includes(c)),()=>{},async req=>{
      called.resolve(req.text);
      return {text:'ok',model:'web'};
    },{paseo:{forSession:()=>null}});
    const conn=await provider.connect({versions:[1],capabilities:['prompt.message','prompt.command']});
    t.after(()=>conn.close());
    conn.onEvent(e=>events.push(e));
    await conn.send({type:'session.open',sessionId:'s',config:{cwd:process.cwd(),mode:'read-only'}});
    const list=events.find(e=>e.type==='session.commands').commands;
    assert.equal(new Set(list.map(c=>c.name)).size,17);
    assert.ok(list.some(c=>c.name==='mgwp-usage'));
    const send=name=>conn.send({type:'session.prompt',sessionId:'s',prompt:{clientMessageId:name,delivery:'auto',input:plain?{type:'message',content:[{type:'text',text:(plain==='switch'?'<chat-history-summary>prior</chat-history-summary>\n':'')+'/'+name}]}:{type:'command',name,arguments:''}}});
    await send('mgwp-unknown');
    await new Promise(resolve=>setImmediate(resolve));
    assert.ok(events.some(e=>e.type==='session.prompt_result'&&e.result.type==='failed'));
    await send('mgwp-status');
    assert.equal(await called.promise,'!mgwp status');
  });
  for(const stop of [false,true])test('steer coalesces text on one active turn / stop='+stop,{timeout:4000},async t=>{
    let provider;
    const ready=Promise.withResolvers(),release=Promise.withResolvers(),done=Promise.withResolvers();
    const calls=[],events=[];
    register({registerProvider:p=>provider=p},(caps,list)=>caps.filter(c=>list.includes(c)),()=>{},async req=>{
      calls.push([req.turnId,req.steering.text,req.access]);
      if(calls.length===1){ready.resolve();await release.promise;}
      return {text:calls.length===1?'old':'revised',model:'web'};
    },{paseo:{forSession:()=>null}});
    const conn=await provider.connect({versions:[1],capabilities:['prompt.message','prompt.steer']});
    t.after(()=>conn.close());
    const send=(type,extra)=>conn.send({sessionId:'s',type,...extra});
    const prompt=(text,delivery='steer')=>send('session.prompt',{prompt:{clientMessageId:text,delivery,input:{type:'message',content:[{type:'text',text}]}}});
    conn.onEvent(e=>{
      events.push(e);
      if(e.type==='session.turn'&&e.state!=='started')done.resolve(e.state);
    });
    await send('session.open',{config:{cwd:process.cwd(),mode:'read-only'}});
    await prompt('original','auto');
    await ready.promise;
    await prompt('first');
    await prompt('second');
    if(stop)await send('session.interrupt');
    release.resolve();
    assert.equal(await done.promise,stop?'canceled':'completed');
    const id=calls[0][0];
    assert.deepEqual(events.filter(e=>e.result).map(e=>e.result),['turn','steer','steer'].map(type=>({type,turnId:id})));
    assert.equal(events.filter(e=>e.state==='started').length,1);
    assert.deepEqual(events.filter(e=>e.item?.type==='assistant_message').map(e=>e.item.text),stop?[]:['revised']);
    assert.deepEqual(calls,[[id,'','read-only'],[id,'first\n\nsecond','read-only']].slice(0,stop?1:2));
  });
  test('auto-delegate reports an immediate interrupt before team planning', {timeout:4000},async t=>{
    let provider,webCalls=0;
    const client={listProfiles:signal=>new Promise((resolve,reject)=>{
      signal.throwIfAborted();
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
    })};
    register({registerProvider:p=>provider=p},caps=>caps,()=>{},async()=>{webCalls++;},{paseo:{forSession:()=>client}});
    const conn=await provider.connect({versions:[1],capabilities:['permission']});
    t.after(()=>conn.close());
    const send=(type,extra)=>conn.send({sessionId:'s',type,...extra});
    const done=Promise.withResolvers(),notes=[];
    conn.onEvent(e=>{
      if(e.item?.type==='notification')notes.push(e.item.message);
      if(e.type==='session.turn'&&e.state==='started')void send('session.interrupt');
      else if(e.type==='session.turn')done.resolve(e.state);
    });
    await send('session.open',{config:{cwd:process.cwd(),mode:'auto-delegate'}});
    await send('session.prompt',{prompt:{clientMessageId:'m',input:{type:'message',content:[{type:'text',text:'!mgwp team 검토해 줘'}]}}});
    assert.equal(await done.promise,'canceled');
    assert.match(notes[0],/자동 위임/);
    assert.match(notes.at(-1),/전송 전에 팀 요청이 취소/);
    assert.equal(webCalls,0);
  });
  const edit={name:'mgwp_edit',actions:[{id:'apply',behavior:'allow'}]};
  const web={name:'mgwp_web_permission',actions:[{id:'allow',behavior:'allow'},{id:'deny',behavior:'deny'}]};
  for(const mode of ['both','interrupt','expired','reject','web-first']){
    test('overlapping file and web approvals / '+mode,{timeout:4000},async t=>{
      let provider,results;
      const deadline=new AbortController();
      const execute=async({ask})=>{
        results=await Promise.allSettled(mode==='web-first'?[
          ask(web,{cancelOnDeny:false}),
          ask(edit,{onDisplay:()=>{
            events.push('start-deadline');
            return deadline.signal;
          }})
        ]:[
          ask(edit,{approvalSignal:deadline.signal}),
          ask(web,{cancelOnDeny:false})
        ]);
        return {text:'ok',model:'web'};
      };
      register({registerProvider:p=>provider=p},caps=>caps,()=>{},execute,{paseo:{forSession:()=>null}});
      const conn=await provider.connect({versions:[1],capabilities:['permission']});
      t.after(()=>conn.close());
      const send=(type,extra)=>conn.send({sessionId:'s',type,...extra});
      const done=Promise.withResolvers(),events=[];
      const answer=(permissionId,selectedActionId,behavior='allow')=>
        send('session.permission',{permissionId,response:{selectedActionId,behavior}});
      let first;
      conn.onEvent(e=>{
        if(e.type==='session.permission'){
          const {id,name}=e.request;
          events.push(name);
          if(name===edit.name){
            first=id;
            if(mode==='interrupt')send('session.interrupt');
            else if(mode==='expired'||mode==='web-first')deadline.abort();
            else if(mode==='reject')answer(id,'cancel','deny');
            else answer(id,'apply');
          }else if(mode==='web-first'){
            setImmediate(()=>answer(id,'allow'));
          }else{
            answer(first,'allow');
            answer(id,'deny','deny');
          }
        }
        if(e.type==='session.permission_resolved')events.push('resolved');
        if(e.type==='session.turn'&&e.state!=='started')done.resolve(e.state);
        if(e.type==='session.runtime_failed'||e.result?.type==='failed')done.reject(new Error(JSON.stringify(e)));
      });
      await send('session.open',{config:{cwd:process.cwd()}});
      await send('session.prompt',{prompt:{clientMessageId:'m',input:{type:'message',content:[{type:'text',text:'hello'}]}}});
      const canceled=mode==='interrupt'||mode==='reject';
      assert.equal(await done.promise,canceled?'canceled':'completed');
      if(mode==='web-first'){
        assert.deepEqual(events,[web.name,'resolved','start-deadline',edit.name,'resolved']);
        assert.equal(results[0].value,'allow');
        assert.equal(results[1].reason,deadline.signal.reason);
        return;
      }
      assert.deepEqual(events,canceled?[edit.name,'resolved']:[edit.name,'resolved',web.name,'resolved']);
      assert.deepEqual(results.map(r=>r.status==='rejected'?'aborted':r.value),
        [mode==='both'?true:mode==='reject'?false:'aborted',canceled?'aborted':'deny']);
    });
  }
}
