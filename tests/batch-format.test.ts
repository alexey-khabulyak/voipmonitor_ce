import assert from 'node:assert/strict'
import test from 'node:test'
import { batchWavName, defaultBatchFormat, validBatchFormat } from '../shared/batchFormat.ts'
import { canVisit, type Identity } from '../shared/access.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { auditRoute } from '../server/utils/audit-policy.ts'

const call = { ID:'5', calldate:'2024-09-27 12:32:49', caller:'55555', called:'555444333222111', callId:'abc123@192.168.1.1' }

test('batch filenames expand VoIPmonitor fields once and preserve each WAV', () => {
  const used = new Set<string>()
  assert.equal(batchWavName(defaultBatchFormat, call, used), '2024-09-27_12-32-49_55555_555444333222111_ID5.wav')
  assert.equal(batchWavName('{callid}', call, used), 'abc123@192.168.1.1.wav')
  assert.equal(batchWavName('{callid}', {...call,callId:call.callId.toUpperCase()}, used), 'ABC123@192.168.1.1 (2).wav')
  assert.equal(batchWavName('{caller}', {...call,caller:null}, used), 'ID5.wav')
  assert.equal(batchWavName('{called}', {...call,called:'{id}'}, used), '{id}.wav')
  assert.equal(batchWavName('{id}-{id}', call, used), 'ID5-ID5.wav')
})

test('filenames are flat, NFC-normalized and bounded even with unsafe SIP values', () => {
  for (const invalid of ['', null, '.', '..', ' a', 'a ', '{unknown}', 'a}', '{{date}}', '{id','x/y', 'x\\y', 'x:y', 'a\0b', 'x\u202e', 'x'.repeat(161)])
    assert.equal(validBatchFormat(invalid),false)
  const used = new Set<string>()
  const name = (callId:string) => batchWavName('{callid}', {...call,callId},used)
  assert.equal(name('../C:\\evil\0?.'), '_C__evil__.wav')
  assert.equal(name('CON'), '_CON.wav')
  assert.equal(name('e\u0301'), 'é.wav')
  assert.equal(name('é'), 'é (2).wav')
  assert.equal(name('я'.repeat(160)), 'я'.repeat(110)+'.wav')
})

test('scoped WAV users may read the standard filename format, editing is unavailable', () => {
  const identity:Identity = {id:'1',name:'user',grants:['system'],pending:false}
  assert.ok(!canVisit({...identity,provider:'voipmonitor'},'/system'))
  assert.ok(!canVisit({...identity,restricted:true},'/system'))
  assert.ok(!canVisit({...identity,grants:['calls','details','wav']},'/system'))
  for (const method of ['GET','PUT']) {
    assert.deepEqual(apiRights('/api/system',method,{}),method==='GET'?['system']:null)
    assert.equal(apiRights('/api/system',method,{},true),null)
    assert.equal(apiRights('/api/system',method,{},false,true),null)
  }
  assert.equal(apiRights('/api/system','POST',{}),null)
  assert.deepEqual(apiRights('/api/calls/batch-format','GET',{},true),['calls','details','wav'])
  assert.equal(apiRights('/api/calls/batch-format','GET',{},true,true),null)
  assert.equal(apiRights('/api/calls/batch-format','PUT',{}),null)
})
