import {test} from 'node:test';
import assert from 'node:assert/strict';
import {suggestions,commands} from '../shared/commands.mjs';

test('bang picker matches slash names and preserves space for arguments',()=>{
  const all=suggestions('mgwp','!mgwp');
  assert.deepEqual(all.map(o=>o.label),commands.map(c=>c.name.slice(5)));
  assert.deepEqual(suggestions('mgwp','!MGWP ST').map(o=>o.value),['!mgwp status']);
  assert.equal(suggestions('mgwp','!mgwp fin')[0].value,'!mgwp find ');
});
test('no completion outside MGWP, inside prose or after arguments',()=>{
  assert.deepEqual(suggestions('codex','!mgwp'),[]);
  for(const s of ['','/mgwp-usage extra','test !mgwp','!mgwp find text','!mgwp status\nmore','!mgwp-not'])
    assert.deepEqual(suggestions('mgwp',s),[]);
});
test('slash picker supports restored MGWP sessions and inserts local syntax',()=>{
  assert.equal(suggestions('mgwp','/mgwp').length,17);
  assert.deepEqual(suggestions('mgwp','/mgwp-sta').map(o=>o.value),['!mgwp status']);
  assert.deepEqual(suggestions('mgwp','/mgwp us').map(o=>o.value),['!mgwp usage']);
  assert.deepEqual(suggestions('codex','/mgwp'),[]);
});
