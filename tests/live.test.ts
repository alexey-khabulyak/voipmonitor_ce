import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { createCallFeed } from '../server/utils/live-feed.ts'
import { callUpdate, collectCalls, parseLiveCalls } from '../server/utils/live-calls.ts'
import { liveState } from '../shared/live.ts'

const a = { id:1, name:'West' }, b = { id:2, name:'East' }
const header = ['callreference','calldate_num','caller','called','duration','connect_duration','lastSIPresponseNum',
  'callid','callerip','calledip','custom_header__private']
const reply = (code=180, seconds=4, total=1) => JSON.stringify([header,[{ total }],
  ['private-reference',1797535075,'001','002',seconds,0,code,'private-call',0xc000020a,0xc0000214,'private-extra']])
const empty = JSON.stringify([header,[{total:0}]])

test('live calls use only allowed columns and stable sensor-specific IDs', async () => {
  const snapshot = await collectCalls([a,b], async () => reply())
  assert.equal(snapshot.calls.size,2)
  const first = callUpdate(snapshot)!
  assert.doesNotMatch(JSON.stringify(first),/private-reference|private-extra|custom_header/)
  assert.equal(first.rows[0]?.callId, 'private-call')
  assert.equal(first.type,'snapshot')
  const row = first.rows[0]!
  assert.equal(row.caller,'001')
  assert.equal(row.source,'192.0.2.10')
  assert.equal(row.destination,'192.0.2.20')
  assert.equal(liveState(row),'Вызов')
  assert.equal(liveState(parseLiveCalls(reply(407),a).rows[0]!),'Аутентификация')
  assert.equal(callUpdate(await collectCalls([a,b], async () => reply(180,6)),snapshot),undefined)
  const after = await collectCalls([a,b], async s => s.id===1 ? reply(200,8) : empty)
  const delta = callUpdate(after,snapshot)!
  assert.equal(delta.type,'delta')
  assert.deepEqual(delta.removed,[first.rows[1]!.id])
  assert.equal(delta.rows.length,1)
  assert.equal(delta.rows[0]?.id,row.id)
  assert.equal(liveState(delta.rows[0]!),'В разговоре')
})

test('empty, limited, partially failed and unavailable sensors remain distinct', async () => {
  const ok = await collectCalls([a],async () => empty)
  assert.equal(ok.status.available,1)
  assert.equal(ok.calls.size,0)
  const partial = await collectCalls([a,b], async s => s===a ? reply(180,2,4) : 'invalid')
  assert.deepEqual(partial.status,{sensors:[a,b],available:1,failed:['East'],limited:['West']})
  const failed = await collectCalls([a],async ()=>'[[]]')
  assert.deepEqual(failed.status,{sensors:[a],available:0, failed:['West'], limited:[]})
  assert.ok(callUpdate(failed,ok))
  assert.equal(callUpdate(ok,failed)?.status.available,1)
})

test('two subscriptions share a single sensor poll, idle feed stops and resume starts fresh', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date']})
  let polls = 0
  let signal: AbortSignal | undefined
  const feed = createCallFeed(async s => {
    signal = s
    polls++
    return collectCalls([a],async () => polls < 3 ? reply(180,polls) : empty)
  })
  const one:string[] = [], two:string[] = []
  const stop1 = feed(p=>one.push(p))
  await setImmediate()
  const stop2 = feed(p=>two.push(p))
  assert.equal(polls,1)
  assert.deepEqual(one,two)
  t.mock.timers.tick(2000)
  await setImmediate()
  assert.equal(polls,2)
  assert.equal(one.length,1)
  stop1()
  t.mock.timers.tick(2000)
  await setImmediate()
  assert.equal(two.length,2)
  assert.equal(JSON.parse(two[1]!).removed.length,1)
  assert.equal(one.length,1)
  stop2()
  assert.ok(signal?.aborted)
  t.mock.timers.tick(6000)
  assert.equal(polls,3)
  const stop3 = feed(p=>one.push(p))
  await setImmediate()
  assert.equal(polls,4)
  assert.equal(JSON.parse(one[1]!).type,'snapshot')
  stop3()
})
