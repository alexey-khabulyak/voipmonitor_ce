import { gzipSync } from 'node:zlib'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chownSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { mediaPath } from '../ops/media/capture.ts'
import { control, datagram, frame, header, words } from './media-fixtures.ts'

function fixture(t: TestContext) {
  const date = '2026-02-20 11:22:33'
  const folder = realpathSync(mkdtempSync(join(tmpdir(),'voipui-worker-')))
  t.after(() => rmSync(folder,{ recursive:true, force:true }))
  if (process.getuid?.() === 0) chownSync(folder,65534,65534)
  const put = (name: string, value: string | Buffer) => {
    const path = ['SIP','RTP','AUDIO'].includes(name) ? mediaPath(folder,date,name as 'SIP'|'RTP'|'AUDIO') : join(folder,name)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,value)
  }
  const run = (kind: string, status = 0, at = date) => {
    const r = spawnSync(process.execPath,['ops/media/main.ts',folder,at,kind,'0.0.0.2'],{ timeout:10000 })
    assert.ifError(r.error)
    assert.equal(r.status,status,r.stderr.toString() || kind+' exit '+r.status)
    return r.stdout
  }
  return { put,run,read:(file: string) => readFileSync(join(folder,file)) }
}

const sip = Buffer.concat([header,frame(1,datagram(Buffer.from('SIP/2.0 200 OK\r\n\r\n')))])
const rtcp = frame(2,datagram(control(201,0,words(5))))
test('worker returns decompressed SIP, merged capture, metrics and ready WAV', t => {
  const { put,run } = fixture(t)
  put('SIP',sip)
  assert.deepEqual(run('sip'),sip)
  assert.deepEqual(run('pcap'),sip)
  assert.deepEqual(run('pcap',0,'2026-02-20 11:22:33.999999'),sip)
  put('RTP',Buffer.concat([header,rtcp]))
  assert.deepEqual(run('pcap'),Buffer.concat([sip,rtcp]))
  const reports = JSON.parse(run('rtcp').toString())
  assert.equal(reports.reports[0].sender,5)
  put('streams.json','[]')
  assert.deepEqual(JSON.parse(run('quality').toString()),{ ...reports,streams:[] })
  const wav = Buffer.concat([Buffer.from('RIFF'),Buffer.alloc(131075,123)])
  put('AUDIO',wav)
  assert.deepEqual(run('audio'),wav)
})

test('worker never streams a partially rewritten capture, records IPs only for completed batches', t => {
  const rules = JSON.stringify({ ranges:[{ size:256, source:0, base:256, span:256 }], batch:true })
  const bad = fixture(t)
  bad.put('ip-ranges.json',rules)
  bad.put('SIP',Buffer.concat([sip,frame(2,datagram(Buffer.from('private')))]))
  assert.equal(bad.run('pcap-ip',3).length,0)
  assert.throws(() => bad.read('ip-used.json'),{ code:'ENOENT' })
  const good = fixture(t)
  good.put('ip-ranges.json',rules)
  good.put('SIP',sip)
  assert.equal(good.run('pcap-ip').length,0)
  assert.deepEqual(JSON.parse(good.read('ip-used.json').toString()),[[0,0],[1,257],[2,258]])
  assert.equal(good.read('rewritten.pcap').readUInt32BE(66),257)
})

test('worker masks product versions that turn out to be hosts in a later packet', t => {
  const { put,run,read }=fixture(t)
  put('ip-ranges.json',JSON.stringify({ranges:[{size:256,source:0,base:256,span:256}],batch:true}))
  const first=frame(1,datagram(Buffer.from('SIP/2.0 200 OK\r\nUser-Agent: Phone/1.2.3.4\r\nServer: PBX 2.3.4.5\r\n\r\n')))
  const last=frame(2,datagram(Buffer.from('SIP/2.0 200 OK\r\nVia: SIP/2.0/UDP 1.2.3.4\r\n\r\n')))
  put('SIP',Buffer.concat([header,first,last]))
  assert.equal(run('pcap-ip').length,0)
  const data=read('rewritten.pcap').toString('latin1')
  assert.ok(data.includes('Phone/0.0.0.0'))
  assert.ok(data.includes('Server: PBX 2.3.4.5'))
  assert.ok(!data.includes('1.2.3.4'))
  assert.deepEqual(JSON.parse(read('ip-used.json').toString()),[[0,0],[1,257],[2,258],[0x01020304,0],[0,0x02030405]])
})

test('worker exit codes distinguish missing, unsupported and invalid files', t => {
  const { put,run } = fixture(t)
  run('pcap',2)
  run('sip',2)
  run('unknown',4)
  run('sip',4,'../SIP')
  put('SIP',Buffer.alloc(24))
  run('pcap',3)
  put('SIP',sip.subarray(0,-1))
  run('pcap',4)
  put('AUDIO','invalid')
  run('audio',4)
})

// Exercise the exact native libraries included in the Linux x64 deployment.
if (process.platform === 'linux' && process.arch === 'x64') {
  test('Linux worker unpacks a real LZO literal and decodes a 20 ms Opus silence packet', t => {
    const { put,run } = fixture(t)
    const sdp = Buffer.concat([header,frame(1,datagram(Buffer.from('a=rtpmap:111 opus/48000/2\r\n')))])
    const lengths = Buffer.alloc(8)
    lengths.writeUInt32LE(sdp.length)
    lengths.writeUInt32LE(sdp.length+4,4)
    put('SIP',Buffer.concat([Buffer.from('LZO'),lengths,Buffer.from([sdp.length+17]),sdp,Buffer.from([17,0,0])]))
    assert.deepEqual(run('sip'),sdp)
    const opus = Buffer.concat([words(0x806f0001,960,42),Buffer.from([0xf8,0xff,0xfe])])
    put('RTP',Buffer.concat([header,frame(2,datagram(opus))]))
    const wav = run('audio')
    assert.equal(wav.readUInt32LE(40),320*4)
    assert.equal(wav.length,44+320*4)
    put('SIP',Buffer.concat([Buffer.from('LZO'),lengths,Buffer.alloc(sdp.length+4)]))
    run('sip',4)
  })
}

test('a late truncated record fails PCAP and audio before stdout, previews mark partial data',t=>{
  const { put,run }=fixture(t)
  const info=Buffer.concat([header,frame(1,datagram(Buffer.from('m=audio 2000 RTP/AVP 0\r\n')))])
  const voice=frame(2,datagram(Buffer.concat([words(0x80000001,0,42),Buffer.alloc(160,77)])))
  const complete=Buffer.concat([header,rtcp,...Array<Buffer>(400).fill(voice)])
  assert.ok(complete.length>65536)
  put('SIP',info)
  put('RTP',Buffer.concat([complete,voice.subarray(0,-1)]))
  put('streams.json','[]')
  assert.equal(run('pcap',4).length,0)
  assert.equal(run('audio',4).length,0)
  assert.equal(JSON.parse(run('quality').toString()).partial,true)
  assert.equal(JSON.parse(run('rtcp').toString()).partial,true)
  assert.deepEqual(run('pcap-sip'),info)
  put('SIP',Buffer.concat([complete,Buffer.alloc(7)]))
  assert.equal(run('pcap-sip',4).length,0)
  put('RTP',complete)
  put('SIP',info)
  assert.deepEqual(run('pcap'),Buffer.concat([info,complete.subarray(24)]))
})

test('SIP previews normalize compressed Linux cooked captures before parsing',t=>{
  const {put,run}=fixture(t)
  const cooked=Buffer.from(header)
  cooked.writeUInt32LE(113,20)
  cooked.writeUInt32LE(0xa1b23c4d)
  const payload=datagram(Buffer.from('SIP/2.0 200 OK\r\n\r\n'))
  const sll=Buffer.concat([Buffer.alloc(14),payload.subarray(12)])
  put('SIP',gzipSync(Buffer.concat([cooked,frame(123456,sll)])))
  assert.deepEqual(run('sip'),Buffer.concat([header,frame(123,payload)]))
})
