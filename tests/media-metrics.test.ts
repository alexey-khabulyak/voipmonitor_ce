import test from 'node:test'
import assert from 'node:assert/strict'
import { Invalid } from '../ops/media/capture.ts'
import { controlBlocks, readMetrics, RtpQuality } from '../ops/media/metrics.ts'
import { control, datagram, endpoints, frame, header, words } from './media-fixtures.ts'

test('jitter, sequence and clock wrap, reordering and duplicates', () => {
  const q = new RtpQuality(8000)
  q.add(0,65535,0xffffff60,8)
  q.add(22000,0,0,8)
  const bin = q.bins.get(0)!
  assert.equal(bin.jitter,0.125)
  q.add(60000,2,320,8)
  assert.equal(bin.lost,1)
  q.add(65000,1,160,8)
  q.add(66000,1,160,8)
  assert.equal(bin.lost,0)
  assert.equal(bin.received,4)
  q.add(3000000,3,480,8)
  assert.ok(!q.bins.has(1))
  const later = q.bins.get(3)!
  assert.equal(later.jitter,null)
  q.add(3020000,4,8000000,8)
  assert.equal(later.resets,1)
  assert.equal(later.jitter,null)
  q.add(3040000,5,8000160,8)
  assert.equal(later.jitter,0)
  q.add(3060000,4000,8000320,8)
  q.add(3080000,4001,8000480,8)
  assert.equal(later.resets,2)
  assert.equal(later.lost,0)
})

test('bounded samples use both endpoints and SSRC and exclude ambiguous streams', () => {
  const packet = (seq: number, ssrc = 14) => datagram(Buffer.concat([words(0x806f0000+seq,seq*960,ssrc),Buffer.from('secret')]))
  const meta = { ...endpoints, ssrc:14, clock:null, payload:111, direction:4 }
  const input = [header,frame(0,packet(0)),frame(20000,packet(1,15)),frame(40000,packet(2)),
    frame(0,packet(3),packet(3).length,12)]
  const result = readMetrics(input,[meta],2000,1)
  assert.ok(result.limited)
  assert.ok(!JSON.stringify(result).includes('secret'))
  assert.deepEqual(result.streams![0]!.samples,[{ second:10, received:2, lost:1, jitter:null, variation:null, resets:0 }])
  for (const stream of readMetrics(input,[meta,meta,{ ...meta,dport:1 }]).streams!) assert.deepEqual(stream.samples,[])
})

test('compound SR and RR preserve signed loss and multiple blocks without exporting SDES', () => {
  const sr = control(200,0,words(7,0,0,0,54,6))
  const rr = control(201,2,Buffer.concat([words(8,0xffffffff,0x80fffffe,65540,480,1,65536),Buffer.alloc(24)]))
  const extra = control(202,0,Buffer.from('not-for-export!!'))
  const { reports } = controlBlocks(Buffer.concat([sr,rr,extra]))
  assert.equal(reports.length,3)
  assert.deepEqual(reports[0],{ sender:7, type:'SR', sent:54, block:null })
  assert.deepEqual(reports[1]!.block,{ ssrc:0xffffffff, fraction:128, lost:-2, sequence:65540, jitter:480, delay:65536 })
  assert.equal(reports[2]!.block!.delay,null)
  assert.ok(!JSON.stringify(reports).includes('not-for-export'))
})

test('RTCP validates padding, lengths and trailing blocks', () => {
  for (const data of [control(201,1,words(0)),control(200,0,words(0)),control(201,32,words(0,0)),
    Buffer.concat([control(201,0,words(0)),Buffer.from('x')])]) assert.throws(() => controlBlocks(data),Invalid)
})

test('reports ignore audio and distinguish skips, partial files and limits', () => {
  const audio = frame(1,datagram(words(0x806f0000,0,0)))
  const invalid = frame(2,datagram(control(201,1,words(0))))
  const rr = frame(3,datagram(control(201,0,words(0))))
  const data = readMetrics([header,audio,invalid,rr,Buffer.from('x')])
  assert.equal(data.skipped,1)
  assert.ok(data.partial)
  assert.equal(data.reports.length,1)
  assert.equal(data.reports[0]!.time,10000003)
  assert.ok(!readMetrics([header,rr],undefined,1).limited)
  assert.ok(readMetrics([header,rr,rr],undefined,1).limited)
})

test('quality reads RTP metadata from snaplen records but rejects short headers and partial RTCP',()=>{
  const meta={ ...endpoints, ssrc:14, clock:48000, payload:111, direction:4 }
  const rtp=(n:number,size:number)=>{
    const data=datagram(Buffer.concat([words(0xb16f0000+n,n*960,14),Buffer.alloc(64,99)]))
    return frame(n*21000,data.subarray(0,size),data.length)
  }
  const rr=datagram(control(201,1,words(1,2,3,4,5,6,7)))
  const result=readMetrics([header,rtp(1,54),rtp(2,62),rtp(3,53),rtp(4,54),frame(95000,rr.subarray(0,54),rr.length)],[meta])
  assert.equal(result.skipped,2)
  assert.deepEqual(result.reports,[])
  const sample=result.streams![0]!.samples[0]!
  assert.equal(sample.received,3)
  assert.equal(sample.lost,1)
  assert.equal(sample.variation,2)
})
