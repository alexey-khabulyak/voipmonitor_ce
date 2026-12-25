import test from 'node:test'
import assert from 'node:assert/strict'
import { recoverEditor } from '../app/composables/recoverEditor.ts'

test('revision recovery never retries a write and asks only for a conflicting row',async()=>{
  for(const [newValue,allow,expected] of [['old',false,2],['edited',false,1],['edited',true,2],['',true,1]] as const) {
    let revision=1,requests=0,questions=0
    await recoverEditor(s=>s,async()=>{requests++;return 2},next=>({
      key:5,original:'old',currentRow:newValue,apply:()=>{revision=next}
    }),()=>{questions++;return allow})
    assert.equal(requests,1)
    assert.equal(revision,expected)
    assert.equal(questions,Number(newValue==='edited'))
  }
  assert.match(await recoverEditor(s=>s,async()=>{throw Error()},()=>assert.fail()),/Не удалось/)
})
