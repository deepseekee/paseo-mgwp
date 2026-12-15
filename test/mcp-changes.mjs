import {mock,test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('MCP file tools over loopback',{skip:!mock.module,timeout:15000},async t=>{
  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const {port}=probe.address();
  await new Promise(resolve=>probe.close(resolve));
  const exports={port,endpointPath:async()=>'/test'};
  mock.module('../server/mcp-config.mjs',Number(process.versions.node.split('.')[0])>=26?{exports}:{namedExports:exports});
  const {openWorkspace,startMcp}=await import('../server/mcp.mjs');
  const {router}=await import('../server/projects.mjs');
  // The temporary directory has no persistent Paseo project grant.
  const root=await mkdtemp(join(tmpdir(),'mgwp-mcp-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  t.mock.method(router,'validate',async(proof,signal)=>{
    signal.throwIfAborted();
    assert.equal(proof.path,root);
  });
  await startMcp();
  let seq=0;
  async function rpc(method,params,signal){
    const id=++seq;
    const response=await fetch('http://127.0.0.1:'+port+'/test',{method:'POST',signal,
      headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id,method,params})});
    const body=await response.json();
    assert.equal(body.id,id);
    assert.equal(body.error,undefined);
    return body.result;
  }
  async function workspace(t,ask,steering){
    const req={signal:t.signal,ask,steering};
    const lease=await openWorkspace({path:root},{req,coding:true,history:[],versions:new Map()});
    t.after(()=>lease.close());
    return (name,args,signal)=>rpc('tools/call',{name,arguments:{workspace:lease.key,...args}},signal);
  }
  const read=path=>readFile(join(root,path),'utf8');
  const write=(path,content)=>writeFile(join(root,path),content);
  const text=response=>response.content[0].text;
  await t.test('all tool schemas explain parameters, optional lines and deletion',async()=>{
    const {tools}=await rpc('tools/list');
    const required={edit_file:['before','after'],create_file:['content'],list_project:[],read_file:[],search_project:['query']};
    for(const [name,fields] of Object.entries(required)){
      const schema=tools.find(tool=>tool.name===name).inputSchema;
      assert.equal(schema.additionalProperties,false);
      assert.deepEqual(schema.required.slice().sort(),['workspace','path',...fields].sort());
      for(const field of Object.values(schema.properties))assert.ok(field.description);
      assert.equal(schema.properties.path.maxLength,240);
      if(name==='search_project')assert.equal(schema.properties.query.maxLength,96);
      if(name==='read_file'){
        for(const key of ['start','end'])assert.equal(schema.properties[key].minimum,1);
      }
      if(name==='edit_file'){
        assert.equal(schema.properties.before.minLength,1);
        assert.ok(!schema.properties.after.minLength);
      }
    }
  });
  await t.test('eleven edits split into ten and one even with large source files',async t=>{
    const paths=Array.from({length:11},(_,i)=>'large-'+i+'.txt');
    const suffix='x'.repeat(120000);
    await Promise.all(paths.map(path=>write(path,'old'+suffix)));
    const cards=[];
    const call=await workspace(t,async card=>{cards.push(card.input.changes.length);return true;});
    const results=await Promise.all(paths.map(path=>call('edit_file',{path,before:'old',after:'new'})));
    assert.deepEqual(cards,[10,1]);
    for(const [i,path] of paths.entries()){
      assert.equal(results[i].isError,false);
      assert.equal(await read(path)==='new'+suffix,true);
    }
  });
  await t.test('64 KiB encoded change fits with RPC overhead, one extra byte fails',async t=>{
    const path='limit.txt',empty={path,content:'',op:'create'};
    const size=65536-Buffer.byteLength(JSON.stringify({nonce:'',actions:[empty]}));
    const content='한'.repeat(Math.floor(size/3))+'x'.repeat(size%3);
    let cards=0;
    const call=await workspace(t,async()=>{cards++;return true;});
    const large=await call('create_file',{path,content:content+'x'});
    assert.match(text(large),/exceeds 64 KiB/);
    assert.equal(cards,0);
    assert.equal((await call('create_file',{path,content})).isError,false);
    assert.equal(cards,1);
    assert.equal(await read(path),content);
  });
  await t.test('two 34 KiB changes need separate cards',async t=>{
    const cards=[];
    const call=await workspace(t,async card=>{cards.push(card.input.changes.length);return true;});
    await Promise.all(['split1.txt','split2.txt'].map(path=>call('create_file',{path,content:'x'.repeat(34*1024)})));
    assert.deepEqual(cards,[1,1]);
  });
  await t.test('workspace accepts 64 calls and rejects call 65',async t=>{
    const call=await workspace(t,async()=>false);
    await write('calls.txt','ok');
    for(let i=0;i<64;i++)assert.equal((await call('read_file',{path:'calls.txt'})).isError,false);
    assert.match(text(await call('read_file',{path:'calls.txt'})),/limit reached/);
  });
  for(const decision of ['allow','deny','disconnect']){
    await t.test('two edits, one approval / '+decision,async t=>{
      const paths=['a.md','b.md'];
      await Promise.all(paths.map(path=>write(path,'old')));
      const cards=[],ready=Promise.withResolvers(),client=new AbortController();
      const call=await workspace(t,async(card,{approvalSignal})=>{
        cards.push(card.input.changes);
        if(decision==='disconnect'){
          ready.resolve();
          await once(approvalSignal,'abort');
          approvalSignal.throwIfAborted();
        }
        return decision==='allow';
      });
      const requests=paths.map((path,i)=>call('edit_file',{path,before:'old',after:path},i?undefined:client.signal));
      if(decision==='disconnect'){
        await ready.promise;
        client.abort();
        await assert.rejects(requests[0],{name:'AbortError'});
        assert.equal((await requests[1]).isError,true);
      }else{
        const results=await Promise.all(requests);
        for(const [i,response] of results.entries()){
          assert.equal(response.isError,decision!=='allow');
          if(decision==='allow')assert.deepEqual(JSON.parse(text(response)).saved,[paths[i]]);
        }
      }
      assert.equal(cards.length,1);
      assert.deepEqual(cards[0].map(a=>a.path).sort(),paths);
      for(const path of paths)assert.equal(await read(path),decision==='allow'?path:'old');
    });
  }
  await t.test('validation errors distinguish missing, ambiguous, unchanged and existing targets',async t=>{
    let prompts=0;
    const call=await workspace(t,async()=>{prompts++;return false;});
    const path='match.txt';
    await write(path,'one two two');
    const errors=[];
    for(const before of ['missing','two','one']){
      const response=await call('edit_file',{path,before,after:'one'});
      assert.equal(response.isError,true);
      errors.push(text(response));
    }
    const exists=await call('create_file',{path,content:'new'});
    assert.equal(exists.isError,true);
    errors.push(text(exists));
    const expected=[/before not found/i,/multiple matches/i,/must differ/i,/already exists/i];
    errors.forEach((message,i)=>assert.match(message,expected[i]));
    assert.ok(errors.every(message=>!message.includes(root)&&!message.includes('one two two')));
    assert.equal(prompts,0);
    assert.equal(await read(path),'one two two');
  });
  await t.test('a steer during approval invalidates the proposed write',async t=>{
    let changed=false;
    const call=await workspace(t,async()=>{changed=true;return true;},{changed:()=>changed});
    const path='superseded.md';
    const response=await call('create_file',{path,content:'stale'});
    assert.equal(changed,true);
    assert.equal(response.isError,true);
    assert.ok(!(await readdir(root)).includes(path));
  });
  await t.test('failed preflight blocks other writes without prompting',async t=>{
    let prompts=0;
    const call=await workspace(t,async()=>{prompts++;return true;});
    const valid={path:'blocked.md',content:'new'};
    await write('unchanged.md','old');
    const [good,bad]=await Promise.all([
      call('create_file',valid),
      call('edit_file',{path:'unchanged.md',before:'missing',after:'new'})
    ]);
    assert.ok(good.isError&&bad.isError);
    assert.match(text(good),/skipped/i);
    assert.match(text(bad),/before not found/i);
    assert.equal(prompts,0);
    assert.equal(await read('unchanged.md'),'old');
    assert.ok(!(await readdir(root)).includes('blocked.md'));
    assert.equal((await call('create_file',valid)).isError,false);
    assert.equal(prompts,1);
    assert.equal(await read(valid.path),valid.content);
    assert.match(text(await call('create_file',valid)),/duplicate/i);
    assert.equal(prompts,1);
  });
  await t.test('mixed batch reports only files saved before a conflict during approval',async t=>{
    const names=['first.md','second.md'];
    let conflict;
    const call=await workspace(t,async card=>{
      conflict=card.input.changes[1].path;
      await write(conflict,'other writer');
      return true;
    });
    await write(names[0],'old');
    const results=await Promise.all([
      call('edit_file',{path:names[0],before:'old',after:'updated'}),
      call('create_file',{path:names[1],content:'updated'})
    ]);
    for(const [i,name] of names.entries()){
      assert.equal(results[i].isError,name===conflict);
      assert.deepEqual(JSON.parse(text(results[i])).saved,name===conflict?[]:[name]);
      assert.equal(await read(name),name===conflict?'other writer':'updated');
    }
  });
  await t.test('approval timer starts on display and the total budget still bounds queue time',async t=>{
    const timeout=AbortSignal.timeout.bind(AbortSignal),timers=[];
    t.mock.method(AbortSignal,'timeout',ms=>{
      if(ms!==45000&&ms!==55000)return timeout(ms);
      const controller=new AbortController();
      timers.push({ms,controller});
      return controller.signal;
    });
    const ready=Promise.withResolvers();
    const ask=async(_card,options)=>{
      ready.resolve(options);
      await once(options.approvalSignal,'abort');
      options.approvalSignal.throwIfAborted();
    };
    ask.queuesApprovals=true;
    const call=await workspace(t,ask);
    const pending=call('create_file',{path:'late.md',content:'late'});
    const options=await ready.promise;
    assert.deepEqual(timers.map(t=>t.ms),[55000]);
    options.onDisplay();
    assert.deepEqual(timers.map(t=>t.ms),[55000,45000]);
    timers[0].controller.abort();
    assert.equal((await pending).isError,true);
    assert.ok(!(await readdir(root)).includes('late.md'));
  });
});
