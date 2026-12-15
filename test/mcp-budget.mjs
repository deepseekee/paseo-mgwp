import {mock,test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';

test('MCP approval timeout, disconnection and duplicate writes',{skip:!mock.module,timeout:8000},async t=>{
  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const {port}=probe.address();
  await new Promise(resolve=>probe.close(resolve));
  const stub=(path,exports)=>mock.module('../server/'+path+'.mjs',
    Number(process.versions.node.split('.')[0])>=26?{exports}:{namedExports:exports});
  stub('mcp-config',{port,endpointPath:async()=>'/test'});
  let writes=0;
  stub('workspace',{...await import('../server/workspace.mjs'),mcpFile:async(action,proof,signal,{req})=>{
    if(action.op==='read')return '{"results":[{"op":"read","items":[[1,"text"]]}]}';
    if(await req.ask({}))writes++;
    return '{}';
  }});
  const {openWorkspace,checkMcp}=await import('../server/mcp.mjs');
  const timeout=AbortSignal.timeout.bind(AbortSignal);
  const timer=new AbortController();
  t.mock.method(AbortSignal,'timeout',ms=>ms===45000?timer.signal:timeout(ms));
  for(const mode of ['allow','disconnect','expire']){
    const ready=Promise.withResolvers(),stages=[],client=new AbortController();
    const req={signal:timeout(6000),ask:async(_,{approvalSignal})=>{
      if(mode==='allow')return true;
      ready.resolve();
      await once(approvalSignal,'abort');
      approvalSignal.throwIfAborted();
    }};
    const disconnected=Promise.withResolvers();
    const session={req,coding:true,trace:s=>{
      stages.push(s);
      if(s==='mcp.create.disconnected')disconnected.resolve();
    }};
    const lease=await openWorkspace({},session);
    t.after(()=>lease.close());
    assert.equal(await checkMcp(req.signal),'ready');
    assert.deepEqual(stages,[]);
    const call=(name='create_file')=>fetch('http://127.0.0.1:'+port+'/test',{method:'POST',signal:client.signal,
      headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',
        params:{name,arguments:{workspace:lease.key,path:'private',...(name==='create_file'?{content:'private'}:{})}}})})
      .then(r=>r.json()).then(body=>body.result);
    const read=await call('read_file');
    assert.equal(read.isError,false);
    assert.equal(session.mcpReads,1);
    assert.equal(JSON.parse(read.content[0].text).results[0].path,'private');
    assert.ok(!read.content[0].text.includes(lease.key));
    assert.equal(session.mcpCalls,1);
    const result=call();
    if(mode==='allow'){
      assert.equal((await result).isError,false);
      assert.equal((await call()).isError,true);
    }else{
      await ready.promise;
      if(mode==='disconnect'){
        client.abort();
        await assert.rejects(result,{name:'AbortError'});
        await disconnected.promise;
      }else{
        timer.abort();
        assert.match((await result).content[0].text,/expired/);
        assert.ok(stages.includes('mcp.create.approval_timeout'));
      }
    }
    await lease.close();
    assert.equal(session.mcpReads,1);
    assert.ok(session.mcpCalls>session.mcpReads);
    assert.equal(writes,1);
    assert.ok(stages.every(s=>!s.includes('private')&&!s.includes(lease.key)));
  }
});
