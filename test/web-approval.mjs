import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {composer} from '../server/sender.mjs';
import {attachmentState} from '../server/transport.mjs';
import {register} from '../server/provider.mjs';

const url='https://gemini.google.com/app/abcd',marker='[MGWP test]',workspace='test-workspace';
test('next prompt after a decision skips disabled history but blocks live permissions',()=>{
  const visible={getClientRects:()=>[{}],matches:()=>false};
  const area={querySelectorAll:()=>[]};
  const editor={...visible,closest:s=>s.startsWith('input-area')?area:null,contains:e=>e===editor};
  const buttons=['Allow once',"Don't allow"].map(innerText=>({...visible,innerText,closest:()=>null,
    getAttribute:key=>key==='aria-disabled'&&innerText==="Don't allow"?'true':null,disabled:innerText==='Allow once'}));
  const document={querySelector:()=>null,querySelectorAll:s=>s.startsWith('[contenteditable')?[editor]:s.startsWith('button,')?buttons:[]};
  const probe=fn=>runInNewContext('('+fn.toString()+')',{document,location:{href:url},getComputedStyle:()=>({})});
  const ready=probe(attachmentState),check=probe(composer);
  assert.equal(ready(url,true).ok,true);
  assert.equal(check(url,{op:'continuity',marker}),false);
  for(const innerText of ['Allow once',"Don't allow"]){
    buttons.push({...buttons[0],innerText,disabled:false});
    assert.equal(ready(url,true).reason,'승인 요청이 열려 있습니다.');
    assert.equal(check(url,{op:'continuity',marker}).blocked,'승인 요청');
    buttons.pop();
  }
});
function fixture(){
  const clicks=[];
  const visible={getClientRects:()=>[{}],closest:()=>null};
  const query={...visible,textContent:marker,compareDocumentPosition:()=>4};
  const card={...visible,contains:b=>buttons.includes(b),
    innerText:'MGWP\nLet Gemini use "read file" from MGWP\nTool: read file\nworkspace: '+workspace+'\npath: GUIDE.md\nDeny\nAllow'};
  const buttons=['Allow','Deny'].map(innerText=>({...visible,innerText,parentElement:card,
    getAttribute:()=>null,closest:s=>s.includes('model-response')?card:null,click:()=>clicks.push(innerText)}));
  const document={querySelectorAll:s=>s.startsWith('button,')?buttons:s.startsWith('user-query')?[query]:
    s.startsWith('model-response')?[card]:[]};
  const run=runInNewContext('('+composer.toString()+')',{document,location:{href:url},crypto,
    Node:{DOCUMENT_POSITION_FOLLOWING:4},getComputedStyle:()=>({})});
  const read=(key=workspace)=>run(url,{op:'reply',marker,workspace:key});
  const decide=(approval,action)=>run(url,{op:'decision',marker,workspace,decision:{...approval,action}});
  return {card,buttons,query,read,decide,clicks,document,run};
}
for(const action of ['allow','deny'])test('collapsed Gemini v2 card and synthetic user message · '+action,()=>{
  const {card,buttons,query,read,decide,clicks,document,run}=fixture();
  const labels=['Allow once',"Don't allow",'Always allow'];
  buttons.push({...buttons[0]});
  buttons.forEach((b,i)=>Object.assign(b,{innerText:labels[i],click:()=>clicks.push(labels[i]),
    closest:s=>/model-response|remy-confirmation/.test(s)?card:null}));
  const row={...buttons[0],tagName:'DIV',innerText:'Let Gemini use create file?',closest:()=>null,
    click(){card.innerText+='\nPath: check.txt\nWorkspace: '+workspace+'\nContent: OK';}};
  card.innerText='MGWP\n'+row.innerText;
  card.querySelectorAll=s=>s.startsWith('.body-row')&&!card.innerText.includes('Workspace:')?[row]:[];
  assert.equal(read().phase,'details');
  assert.deepEqual(clicks,[]);
  const {approval}=read();
  assert.ok(approval.details.includes('check.txt'));
  const {label}=decide(approval,action);
  assert.deepEqual(clicks,[action==='allow'?labels[0]:labels[1]]);
  const follow={...query,textContent:label,innerText:'You said '+label+'\n\n'+label};
  document.querySelectorAll=s=>s.startsWith('user-query')?[query,follow]:[];
  const check=decisions=>run(url,{op:'reply',marker,workspace,decisions});
  assert.equal(check([]).phase,'marker');
  assert.equal(check([label]).phase,'container');
  follow.innerText+=' extra';
  assert.equal(check([label]).phase,'marker');
});
test('Paseo relays explicit choices only, without interrupting the turn on Deny',{timeout:5000},async t=>{
  let provider;
  const cases=[
    {behavior:'allow',selectedActionId:'allow'},
    {behavior:'deny',selectedActionId:'deny'},
    {behavior:'allow'},
    {behavior:'deny',selectedActionId:'allow'},
    {behavior:'deny',selectedActionId:'deny',interrupt:true}
  ];
  const clicks=[],done=Promise.withResolvers();
  const stop=register({registerProvider:p=>provider=p},(_,caps)=>caps,()=>{},async req=>{
    for(const response of cases){
      const f=fixture(),{approval}=f.read();
      const action=await req.ask({name:'mgwp_web_permission',kind:'tool',description:approval.details,
        actions:['allow','deny'].map(id=>({id,label:id,behavior:id}))},{cancelOnDeny:false});
      f.decide(approval,action);
      clicks.push(...f.clicks);
    }
    return {text:'ok',model:'fixture'};
  },{paseo:{forSession:()=>null,close(){}}});
  t.after(stop);
  const conn=await provider.connect({versions:[1]});
  const sessionId='test';
  let index=0;
  conn.onEvent(e=>{
    if(e.type==='session.permission')void conn.send({type:e.type,sessionId,permissionId:e.request.id,response:cases[index++]});
    if(e.type==='session.turn'&&e.state==='completed')done.resolve();
    if(e.error||e.result?.error)done.reject(new Error('provider failed'));
  });
  await conn.send({type:'session.open',sessionId,requestId:'open',config:{cwd:process.cwd(),mode:'read-only'}});
  await conn.send({type:'session.prompt',sessionId,prompt:{clientMessageId:'u',input:{type:'message',content:[{type:'text',text:'read file'}]}}});
  await done.promise;
  assert.equal(index,cases.length);
  assert.deepEqual(clicks,['Allow','Deny']);
});
for(const action of ['allow','deny'])test('inline approval relays only '+action+' once',()=>{
  const {read,clicks,decide}=fixture();
  const {approval,blocked,raw}=read();
  assert.equal(blocked,'승인 요청');
  assert.equal(raw,undefined);
  assert.ok(approval.details.includes('GUIDE.md')&&!approval.details.includes(workspace));
  assert.deepEqual(clicks,[]);
  assert.ok(decide(approval,action).clicked);
  assert.ok(!decide(approval,action).clicked);
  assert.ok(read().waiting);
  assert.deepEqual(clicks,[action==='allow'?'Allow':'Deny']);
});
test('stale or ambiguous decisions and unrelated workspaces cannot click',()=>{
  for(const mutate of [f=>f.card.innerText+='!',f=>f.buttons.push({...f.buttons[0]}),
    f=>f.buttons[1]={...f.buttons[1]},f=>f.query.textContent='different',f=>f.buttons[0].disabled=true]){
    const f=fixture();
    assert.equal(f.read('different').approval,undefined);
    const {approval}=f.read();
    assert.ok(!f.decide(approval,'cancel').clicked);
    mutate(f);
    assert.ok(!f.decide(approval,'allow').clicked);
    assert.deepEqual(f.clicks,[]);
  }
});
