import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseQuota} from '../server/quota.mjs';

test('usage percentages and local reset times come from their own rows',()=>{
  const now=new Date(2026,11,15,10,39);
  const rows=parseQuota(['Current usage\ninfo\n23% used\nResets at 2:25 PM','Weekly limit\nResets Dec 16 at 10:25 PM\n21% used'],now);
  assert.deepEqual(rows.map(w=>[w.shortLabel,w.usedPct,w.remainingPct,w.resetsAt]),[
    ['5h',23,77,new Date(2026,11,15,14,25).toISOString()],
    ['wk',21,79,new Date(2026,11,16,22,25).toISOString()]]);
});
test('Korean quota, midnight and next year',()=>{
  const now=new Date(2026,11,31,23);
  const rows=parseQuota(['현재 사용량\n0% 사용\n오전 12:30에 초기화','주간 한도\n1월 2일 오후 4:30에 재설정\n100% 사용함'],now);
  assert.deepEqual(rows.map(w=>[w.usedPct,w.resetsAt]),[[0,new Date(2027,0,1,0,30).toISOString()],[100,new Date(2027,0,2,16,30).toISOString()]]);
});
test('ambiguous or unrelated usage never produces a percentage',()=>{
  assert.deepEqual(parseQuota(['Plan\n10% used','Weekly limit\n110% used','Current usage\n98% left','Weekly limit\n1% used\n30% used']),[]);
  assert.deepEqual(parseQuota(null),[]);
});
