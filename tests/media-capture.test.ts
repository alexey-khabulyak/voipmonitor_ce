import { gzipSync,zstdCompressSync } from 'node:zlib'
import test from 'node:test'
import assert from 'node:assert/strict'
import { blocks, capture, merge, mediaPath, Missing, Invalid, Unsupported } from '../ops/media/capture.ts'
import { frame, header } from './media-fixtures.ts'

function combine(...files: Buffer[]) {
  return Buffer.concat([...merge(files.map((file,i) => ({ data: [header,file], sip: !i })))])
}

test('merge keeps wire length and SIP first on ties', () => {
  const sip = frame(3,Buffer.from('INVITE'),123), bye = frame(5,Buffer.from('BYE'))
  const media = Buffer.concat([frame(3,Buffer.from('RTP')),frame(4,Buffer.from('RTCP'))])
  assert.deepEqual(combine(Buffer.concat([sip,bye]),media), Buffer.concat([header,sip,media,bye]))
})

test('one capture is sufficient even with another empty stream', () => {
  const data = Buffer.concat([frame(1,Buffer.from('INVITE')),frame(2,Buffer.from('BUSY'))])
  for (const files of [[data],[Buffer.alloc(0),data]]) assert.deepEqual(combine(...files),Buffer.concat([header,data]))
})

test('empty, truncated, unsupported and malformed captures are distinguished', () => {
  assert.throws(() => combine(Buffer.alloc(0)),Missing)
  assert.throws(() => capture([Buffer.alloc(24)]),Unsupported)
  const data = frame(1,Buffer.from('frame'))
  for (let n = 1; n < data.length; n++) assert.throws(() => combine(data.subarray(0,n)),Invalid)
  assert.throws(() => combine(frame(1000000,Buffer.alloc(1))),Invalid)
  assert.throws(() => combine(frame(0,Buffer.alloc(4),3)),Invalid)
})

test('spool paths only accept exact dates and predetermined directories', () => {
  for (const date of ['../test','2026-02-31 01:02:03','2026-01-02 03:04:05/..'])
    assert.throws(() => mediaPath('/tmp',date,'SIP'),Invalid)
  assert.throws(() => mediaPath('/tmp','2026-01-02 03:04:05','../x' as 'SIP'),Invalid)
})

test('split LZO headers and records, reject bad sizes before decoding', () => {
  const record = frame(1,Buffer.from('abc'))
  const bytes = Buffer.concat([header,record])
  const chunks = [Buffer.from('LZO')]
  for (const byte of bytes) chunks.push(Buffer.from([1,0,0,0,1,0,0,0,byte]))
  const decoder = () => (data: Buffer) => data
  const stream = capture(blocks(Array.from(Buffer.concat(chunks),b => Buffer.from([b])),decoder))
  assert.deepEqual([...stream.packets],[{ time:10000001, record }])
  for (const size of ['01','0000000001000000','0100100001000000','0100000001001000','0100000001000000'])
    assert.throws(() => [...blocks([Buffer.from('LZO'),Buffer.from(size,'hex')])],Invalid)
})

test('gzip and zstd inputs split across magic bytes, invalid checksums and truncation',()=>{
  const plain=Buffer.concat([header,frame(123,Buffer.from('abc'))])
  for(const compress of [gzipSync,zstdCompressSync]) {
    const data=compress(plain)
    assert.deepEqual(Buffer.concat([...blocks([data.subarray(0,1),data.subarray(1)])]),plain)
    assert.throws(()=>[...blocks([data.subarray(0,7)])],Invalid)
  }
})
test('Linux cooked v1 and v2 normalize both lengths and nanosecond timestamps for merged files',()=>{
  for(const [link,length] of [[113,16],[276,20]] as const) {
    const h=Buffer.from(header),data=Buffer.alloc(length)
    h.writeUInt32LE(0xa1b23c4d)
    h.writeUInt32LE(link,20)
    data.writeUInt16BE(0x0800,link===113?14:0)
    const input=Buffer.concat([h,frame(123456789,Buffer.concat([data,Buffer.from('payload')]),length+50)])
    const expected=Buffer.concat([Buffer.alloc(12),Buffer.from([8,0]),Buffer.from('payload')])
    assert.deepEqual(Buffer.concat([...merge([{sip:true,data:[input]}])]),Buffer.concat([header,frame(123456,expected,64)]))
    assert.throws(()=>[...capture([h,frame(0,data.subarray(1))]).packets],Invalid)
    assert.equal(h.readUInt32LE(20),link)
  }
})
