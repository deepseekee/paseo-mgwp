import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {composer} from '../server/sender.mjs';

function read({marker='current',loading=false,spinner=false,footer=true,count=1,recover=true,raw='answer',card=false}={}){
  const url='https://gemini.google.com/app/abcd';
  const node={getClientRects:()=>[{}],closest:()=>null,querySelector:()=>null,querySelectorAll:()=>[]};
  const query={...node,textContent:marker,compareDocumentPosition:()=>4};
  const body={...node,innerText:raw};
  const response={...node,matches:()=>loading,querySelector:s=>card&&s==='remy-confirmation-card-v2'?node:null,querySelectorAll:s=>
    s.startsWith('response-footer')&&footer?[node]:
    s.startsWith('mat-progress')&&spinner?[node]:
    s.startsWith('response-content')?Array(count).fill(body):[]};
  const document={querySelectorAll:s=>s.startsWith('user-query')?[query]:s.startsWith('model-response')?[response]:[]};
  const run=runInNewContext('('+composer.toString()+')',{document,location:{href:url},
    Node:{DOCUMENT_POSITION_FOLLOWING:4},getComputedStyle:()=>({})});
  return run(url,{op:'reply',marker:'current',workspace:'secret',recover});
}
test('recovery requires a completed, unique region for the current question',()=>{
  assert.equal(read().raw,'answer');
  assert.equal(read().recovered,true);
  for(const opts of [{marker:'old'},{footer:false},{count:2},{recover:false},{raw:'secret'}])
    assert.equal(read(opts).raw,undefined);
});
test('generation indicators take precedence over a footer',()=>{
  for(const opts of [{loading:true},{spinner:true}])assert.equal(read(opts).busy,true);
});
test('a confirmation card without active buttons is never an answer',()=>{
  for(const opts of [{card:true},{raw:'Choose to let Gemini take action on this app without asking again.'}]){
    assert.equal(read(opts).phase,'details');
    assert.equal(read(opts).raw,undefined);
  }
});
