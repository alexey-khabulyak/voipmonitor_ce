import test from 'node:test'
import assert from 'node:assert/strict'
import { captureManagers, headerManagers, refreshManagers } from '../server/utils/header-managers.ts'

test('header refresh respects explicit Manager targets and the original single host',()=>{
  assert.deepEqual(headerManagers(undefined,'192.0.2.1'),[{host:'192.0.2.1',port:5029}])
  assert.equal(headerManagers('192.0.2.1:5029, 192.0.2.2:5030').length,2)
  for(const s of ['','localhost:80','192.0.2.1:0','192.0.2.1:65536','192.0.2.1:1,192.0.2.1:1'])
    assert.throws(()=>headerManagers(s,'192.0.2.1'))
})
test('unacknowledged Manager leaves publication pending until a complete retry',async()=>{
  const seen:number[]=[]
  await assert.rejects(refreshManagers([1,2],async n=>{
    if(n===1) throw Error()
    await new Promise(resolve=>setTimeout(resolve,10))
    seen.push(n)
  }))
  assert.deepEqual(seen,[2])
  await refreshManagers([1,2],async n=>{seen.push(n)})
  assert.deepEqual(seen,[2,1,2])
})

test('capture rules reload on every listed sensor and stay pending when one does not answer', async () => {
  assert.deepEqual(captureManagers(undefined,'sensor.lan','5030'),[{host:'sensor.lan',port:5030}])
  assert.deepEqual(captureManagers('','10.0.0.1'),[{host:'10.0.0.1',port:5029}])
  const list=captureManagers('10.0.0.1:5029, 10.0.0.2:5030','ignored','1')
  assert.deepEqual(list,[{host:'10.0.0.1',port:5029},{host:'10.0.0.2',port:5030}])
  assert.throws(()=>captureManagers('10.0.0.1:5029,10.0.0.1:5029'))
  assert.throws(()=>captureManagers('sensor.lan:5029'))
  const called:string[]=[]
  await refreshManagers(list,async m=>{ called.push(m.host) })
  assert.deepEqual(called,['10.0.0.1','10.0.0.2'])
  await assert.rejects(refreshManagers(list,async m=>{ if(m.port===5030) throw Error('down') }))
})
