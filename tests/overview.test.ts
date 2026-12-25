import assert from 'node:assert/strict'
import test from 'node:test'
import { sensorValue } from '../server/utils/db.ts'
import { callTiming } from '../server/utils/call-timing.ts'

const connected = { duration: 17, connect_duration: 9, progress_time: 0, bye: 3, post_bye_delay: '0.000' }
test('native DECIMAL durations are numeric without parsing large IDs or wide decimal results', () => {
  const value=(text:string|null,type='NEWDECIMAL',length=11) =>
    sensorValue({ type,length,string:()=>text },()=>text)
  assert.equal(value(null),null)
  assert.equal(value('0.000'),0)
  assert.equal(value('10.001'),10.001)
  assert.equal(value('9.990','DECIMAL'),9.99)
  assert.equal(value('18446744073709551615','LONGLONG',20),'18446744073709551615')
  assert.equal(value('1000000000000000.001','NEWDECIMAL',21),'1000000000000000.001')
  assert.equal(value('2026-12-21 08:40:00.100','DATETIME',23),'2026-12-21 08:40:00.100')
  const result=callTiming({ ...connected,duration:10.001,connect_duration:9.99,progress_time:0.249 },[])
  assert.equal(result.answer,11000)
  assert.equal(result.progress,249000)
})

function event(us: number, kind: string | number) {
  return { time: String(us), request: typeof kind === 'string' ? kind : null, code: typeof kind === 'number' ? kind : null }
}
test('uses first INVITE progress and answer, not subsequent INFO or BYE responses', () => {
  const events = [
    event(0, 'INVITE'), event(284, 100), event(236019, 183), event(236020, 180),
    event(7999109, 200), event(8000166, 'ACK'), event(14479453, 'INFO'), event(14488251, 200),
    event(17088458, 'BYE'), event(17123153, 200),
  ]
  assert.deepEqual(callTiming(connected, events), {
    progress: 236019, progressFromCdr: false, answer: 7999109, estimated: false, bye: 17088458, confirmation: 34695,
  })
})
test('keeps CDR precision distinct, including zero and missing times', () => {
  assert.deepEqual(callTiming(connected, []), {
    progress: 0, progressFromCdr: true, answer: 8000000, estimated: true, bye: null, confirmation: 0,
  })
  const none = { duration: null, connect_duration: null, progress_time: null, bye: null, post_bye_delay: null }
  assert.deepEqual(callTiming(none, []), {
    progress: null, progressFromCdr: true, answer: null, estimated: false, bye: null, confirmation: null,
  })
  assert.equal(callTiming({ ...connected, connect_duration: 0 }, []).answer, 17000000)
  assert.equal(callTiming({ ...connected, duration: 5 }, []).answer, null)
})
test('does not treat CANCEL, a failed INVITE or PRACK 200 as an answer', () => {
  const cancelled = [event(0,'INVITE'), event(500,180), event(5000,'CANCEL'), event(5100,200), event(5200,487)]
  const unanswered = { ...connected, bye: 0, connect_duration: 0, post_bye_delay: null }
  assert.equal(callTiming(unanswered, cancelled).answer, null)
  assert.equal(callTiming(unanswered, [event(0,'INVITE'), event(1000,486)]).answer, null)
  assert.equal(callTiming(connected, [event(0,'INVITE'), event(10,'PRACK'), event(100,200)]).estimated, true)
  assert.equal(callTiming(connected, [event(0,'INVITE'), event(100,486), event(200,200)]).estimated, true)
  assert.equal(callTiming({ ...connected, bye: 2 },
    [event(12000,'BYE'), event(12300,200)]).confirmation, null)
})
