import test from 'node:test'
import assert from 'node:assert/strict'
import { jitterMs, lossPercent, reportedStream, type RtcpReport } from '../shared/rtcp.ts'

const stream = { ssrc: 0xffffffff, source: '192.0.2.1', destination: '192.0.2.2',
  sport: 10000, dport: 20000, direction: 4, payload: 316 }
const report: RtcpReport = { type: 'SR', time: 1, source: stream.destination, destination: stream.source,
  sport: 20001, dport: 10001, sender: 123, sent: 48, block: {
    ssrc: stream.ssrc, fraction: 255, lost: -2, sequence: 3, jitter: 480, delay: null,
  } }

test('RTCP matches the reported SSRC in reverse IP direction and never guesses the sender', () => {
  const other = { ...stream, ssrc: report.sender, direction: 8, source: report.source, destination: report.destination }
  assert.equal(reportedStream(report, [other,stream]),stream)
  assert.equal(reportedStream(report, [other]),undefined)
  assert.equal(reportedStream({ ...report, block: null }, [other]),undefined)
  assert.equal(reportedStream({ ...report, source: stream.source }, [stream]),undefined)
  const alternate = { ...stream, sport: 10 }
  assert.equal(reportedStream(report,[alternate,stream]),stream)
  assert.equal(reportedStream({...report, sport: 20000, dport: 10000},[alternate,stream]),stream)
  assert.equal(reportedStream(report,[stream,stream]),undefined)
})
test('RTCP fractions use 256 and jitter uses the codec clock only when known', () => {
  assert.equal(lossPercent(0),0)
  assert.equal(lossPercent(128),50)
  assert.equal(lossPercent(255),99.609375)
  assert.equal(jitterMs(480,316),10)
  assert.equal(jitterMs(80,9),10)
  assert.equal(jitterMs(0,0),0)
  assert.equal(jitterMs(480,null),null)
  assert.equal(jitterMs(480,115),null)
})
