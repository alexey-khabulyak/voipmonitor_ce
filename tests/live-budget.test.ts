import test from 'node:test'
import assert from 'node:assert/strict'
import { liveBudget,liveOwner } from '../server/utils/live-budget.ts'

test('live limits share message capacity across tabs and isolate unrelated accounts',()=>{
  const accept=liveBudget()
  const tabs=[{userId:'A',accept,audio:true},{userId:'A',accept,capture:true},{userId:'B',accept:liveBudget(),audio:true}]
  assert.deepEqual(liveOwner(tabs,'A'),{sockets:2,audio:1,captures:1,accept})
  for(let i=0;i<64;i++) assert.ok(accept('ping',1000))
  assert.equal(liveOwner(tabs,'A').accept!('ping',1500),false)
  assert.ok(liveOwner(tabs,'B').accept!('ping',1500))
  assert.ok(accept('ping',2000))
  assert.equal(accept('я'.repeat(8193),2000),false)
  assert.equal(liveOwner(tabs.slice(2),'A').sockets,0)
})
