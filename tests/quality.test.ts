import assert from 'node:assert/strict'
import test from 'node:test'
import { qualityPoints, traceSegments, nearestTime, type QualityCapture } from '../shared/quality.ts'
import { mediaMetrics } from '../server/utils/media-metrics.ts'

const stream = { direction: 4 as const, ssrc: 44, payload: 316, source: '192.0.2.1', destination: '192.0.2.2',
  sport: 7000, dport: 8000, samples: [1,2,4,5,6].map(second => ({
    second, resets: second === 6 ? 1 : 0, received: 49, lost: second === 2 ? 1 : 0,
    jitter: second === 4 ? null : 0, variation: null,
  })) }
const report = { time: 1600123, type: 'RR' as const, source: stream.destination, destination: stream.source,
  sport: 8001, dport: 7001, sender: 99, sent: null,
  block: { ssrc: 44, fraction: 24, lost: 22, jitter: 0, sequence: 361, delay: null } }
const capture: QualityCapture = { streams: [stream], reports: [report, {...report, block: null},
  {...report, source: '192.0.2.10'}], skipped: 0, limited: false, partial: false }

test('media responses keep only chart and report data at every depth', () => {
  const worker = { ...capture, file:'private', reports:[
    { ...report, cname:'private', block:{ ...report.block, text:'private' } }, ...capture.reports.slice(1),
  ], streams:[{ ...stream, clock:8000, caller:'private',
    samples:stream.samples.map(sample => ({ ...sample, packet:'private' })) }] }
  assert.deepEqual(mediaMetrics('quality',worker),capture)
  const { streams, ...rtcp } = capture
  assert.deepEqual(mediaMetrics('rtcp',worker),rtcp)
  const sr = { ...report, type:'SR', sent:0, block:{ ...report.block, lost:-1 } }
  assert.deepEqual(mediaMetrics('rtcp',{ ...rtcp, reports:[sr] }).reports,[sr])
})

test('media metrics reject text in endpoint, report and sample fields without echoing input', () => {
  for (const bad of [{ source:'sip:private' },{ type:'private' },{ sender:'1234' },{ block:{ ...report.block, lost:'private' } }])
    assert.throws(() => mediaMetrics('rtcp',{ ...capture, reports:[{ ...report, ...bad }] }),/^Error: Invalid media metrics$/)
  for (const bad of [{ destination:'private' },{ payload:'private' },{ samples:[{ ...stream.samples[0], jitter:'private' }] }])
    assert.throws(() => mediaMetrics('quality',{ ...capture, streams:[{ ...stream, ...bad }] }),/^Error: Invalid media metrics$/)
})

test('quality separates RTP sequence gaps from RTCP interval loss and ignores unmatched reports', () => {
  const rtp = qualityPoints(capture,false)
  assert.deepEqual(rtp.map(p => p.loss), [0,2,0,0,0])
  assert.equal(rtp[2]!.jitter,null)
  const rtcp = qualityPoints(capture,true)
  assert.equal(rtcp.length,1)
  assert.equal(rtcp[0]!.time,1600.123)
  assert.equal(rtcp[0]!.loss,9.375)
  assert.equal(rtcp[0]!.jitter,0)
  assert.equal(rtcp[0]!.received,null)
})

test('quality breaks traces across silence, missing clocks and timestamp resets', () => {
  const pts = qualityPoints(capture,false)
  assert.deepEqual(traceSegments(pts,'loss',n=>n).map(p=>p.length),[2,3])
  assert.deepEqual(traceSegments(pts,'jitter',n=>n).map(p=>p.length),[2,1,1])
  assert.deepEqual(traceSegments(pts,'variation',n=>n),[])
  assert.deepEqual(traceSegments(pts,'loss',()=>1)[0]!.map(p=>p.loss),[0,2])
  assert.equal(nearestTime([1,4,8],6.1),2)
  assert.equal(nearestTime([1,4,8],-1),0)
  assert.equal(nearestTime([1,4,8],9),2)
})
