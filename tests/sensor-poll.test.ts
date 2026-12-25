import test from 'node:test'
import assert from 'node:assert/strict'
import { sensorPoll } from '../server/utils/sensor-poll.ts'
import { collectCalls, parseLiveCalls, sensorUnknown } from '../server/utils/live-calls.ts'

const sensors = [{id:1,name:'A'},{id:2,name:'B'}]
const empty = JSON.stringify([['callreference','calldate_num','caller','called','duration','connect_duration','lastSIPresponseNum']])
test('one stalled Manager neither blocks healthy Live polls nor ends absent calls',async () => {
  const cache = {poll:sensorPoll<ReturnType<typeof parseLiveCalls>>(0,5),revision:1,signal:new AbortController().signal}
  const late = Promise.withResolvers<string>()
  const reads:number[] = []
  const run = () => collectCalls(sensors,async s => {
    reads.push(s.id)
    return s.id === 1 ? empty : late.promise
  },cache)
  const first = await run()
  assert.deepEqual(first.failedIds,[2])
  assert.equal(sensorUnknown(first,2),true)
  await run()
  assert.deepEqual(reads,[1,2,1])
  late.resolve(empty)
  assert.equal((await run()).status.available,2)
  assert.equal(reads.length,4)
  await run()
  assert.equal(reads.length,6)
})

test('registration TTL starts at completion, retry delay and registry revision are per sensor',async () => {
  let now = 0
  const poll = sensorPoll<number>(4000,5,()=>now)
  const late = Promise.withResolvers<number>()
  let count = 0
  const run = (rev=1) => poll(rev,sensors,async s => {
    if (s.id === 1) return now
    if (++count === 1) return late.promise
    throw Error('unavailable')
  })
  assert.equal((await run())[1]!.status,'rejected')
  now = 5000
  await run()
  assert.equal(count,1)
  late.resolve(2)
  await run()
  now = 8999
  assert.deepEqual((await run())[1],{status:'fulfilled',value:2})
  now = 9000
  await run()
  now += 4000
  await run()
  now += 4000
  await run()
  assert.equal(count,3)
  await run(2)
  assert.equal(count,4)
})

test('only usable Manager can finish after grace, a new feed cannot reuse previous results',async () => {
  const poll = sensorPoll<number>(4000,1)
  let n = 0
  const run = (signal:AbortSignal) => poll(1,sensors,async s => {
    if (s.id === 2) throw Error()
    await new Promise(resolve => setTimeout(resolve,10))
    return ++n
  },signal)
  for(const value of [1,2]) assert.deepEqual((await run(new AbortController().signal))[0],{status:'fulfilled',value})
})
