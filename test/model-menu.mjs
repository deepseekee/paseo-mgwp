import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readTurnMenu} from '../server/browser.mjs';

const rows=()=>[{key:'a',label:'Auto',selected:false},{key:'n',label:'Gemini 4 Neon',selected:true}];
function fixture(overrides={}){
  const stages=[];
  const handlers={open:()=>true,list:rows,state:()=>({active:'Neon'}),levels:()=>[],close:()=>true,...overrides};
  return {stages,run:(reload,signal=AbortSignal.timeout(20000),resetFocus)=>
    readTurnMenu(op=>handlers[op](),signal,stage=>stages.push(stage),reload,resetFocus)};
}
test('a hidden model button recovers on focus reset without reloading',async()=>{
  let visible=false;
  const f=fixture({open:()=>visible});
  await f.run(()=>assert.fail('unnecessary reload'),undefined,async()=>{visible=true;});
  assert.deepEqual(f.stages,['model.button_wait','model.focus_reset','model.ready']);
});
test('delayed button and missing checkmark resolve from a unique live label',async()=>{
  let opened=false;
  const f=fixture({open:()=>opened||(opened=true,false),list:()=>rows().map(r=>({...r,selected:false}))});
  assert.equal((await f.run()).find(r=>r.selected).key,'n');
  assert.deepEqual(f.stages,['model.button_wait','model.ready']);
});
test('transient conflicting selection is polled again before accepting the menu',async()=>{
  let polls=0;
  const f=fixture({state:()=>({active:++polls===1?'Auto':'Neon'})});
  await f.run();
  assert.equal(polls,2);
});
test('cancel stops recovery while waiting for the button',async()=>{
  const controller=new AbortController();
  const f=fixture({open:()=>{controller.abort();return false;}});
  await assert.rejects(f.run(undefined,controller.signal),{name:'AbortError'});
  assert.ok(!f.stages.includes('model.retry'));
});
test('never proceeds with an ambiguous menu when reload is unsafe',async()=>{
  const f=fixture({list:()=>rows().map(r=>({...r,selected:true}))});
  await assert.rejects(f.run(async()=>false),/선택 표시가 여러 개/);
  assert.deepEqual(f.stages,['model.multiple_selected','model.retry','model.multiple_selected',
    'model.reload_skipped','model.failed']);
});
test('recover once after duplicate keys clear on reload',async()=>{
  let reloads=0;
  const f=fixture({list:()=>reloads?rows():rows().map(r=>({...r,key:'duplicate'}))});
  await f.run(async()=>{reloads++;return true;});
  assert.equal(reloads,1);
  assert.equal(f.stages.at(-1),'model.recovered');
});
test('persistent selection conflict stops after a single reload',async()=>{
  let reloads=0;
  const f=fixture({state:()=>({active:'Auto',selectedId:'a'})});
  await assert.rejects(f.run(async()=>{reloads++;return true;}),/선택 표시가 다릅니다/);
  assert.equal(reloads,1);
  assert.equal(f.stages.at(-1),'model.failed');
});
