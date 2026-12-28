import test from 'node:test'
import assert from 'node:assert/strict'
import { canVisit, type Identity } from '../shared/access.ts'
import { readPcap, maxBytes } from '../app/lib/pcap-import.ts'

function frame(text: string | Buffer, tcp = false) {
  const data = Buffer.from(text)
  const frame = Buffer.alloc(18 + 20 + (tcp ? 20 : 8) + data.length)
  frame.writeUInt16BE(0x8100, 12)
  frame.writeUInt16BE(0x800, 16)
  frame[18] = 0x45
  frame.writeUInt16BE(frame.length - 18, 20)
  frame[27] = tcp ? 6 : 17
  frame.set([192, 0, 2, 1, 192, 0, 2, 2], 30)
  frame.writeUInt16BE(5060, 38)
  frame.writeUInt16BE(5080, 40)
  if (tcp) frame[50] = 0x50
  else frame.writeUInt16BE(data.length + 8, 42)
  data.copy(frame, frame.length - data.length)
  return frame
}

function capture(frames: Buffer[], little = true, nano = false, link = 1) {
  const file = Buffer.alloc(24 + frames.reduce((n, f) => n + 16 + f.length, 0))
  const view = new DataView(file.buffer, file.byteOffset)
  view.setUint32(0, nano ? 0xa1b23c4d : 0xa1b2c3d4, little)
  view.setUint16(4, 2, little)
  view.setUint16(6, 4, little)
  view.setUint32(16, 65535, little)
  view.setUint32(20, link, little)
  let pos = 24
  for (const f of frames) {
    view.setUint32(pos, 1790000000, little)
    view.setUint32(pos + 4, 123456, little)
    view.setUint32(pos + 8, f.length, little)
    view.setUint32(pos + 12, f.length, little)
    f.copy(file, pos + 16)
    pos += 16 + f.length
  }
  return file
}

const invite = frame('INVITE sip:1002@example.org SIP/2.0\r\nFrom: <sip:1001@example.org>\r\nCall-ID: Demo-01\r\nAuthorization: secret\r\n proxy-secret\r\nProxy-Authorization: hidden\r\nCSeq: 1 INVITE\r\n\r\nFrom: body-secret\r\n')
const response = frame('SIP/2.0 486 Busy Here\r\ni: Demo-01\r\n\r\n', true)
const rtp = frame(Buffer.from('8008002a000001230102030400', 'hex'))

test('local PCAP page requires the GUI upload permission without visibility limits', () => {
  const visit = (changes: Partial<Identity>) => canVisit({
    id:'gui:1', provider:'voipmonitor', nativeActions:{uploadPcap:true} as Identity['nativeActions'], name: 'reader', pending: false, grants: ['pcap', 'sip'], ...changes,
  }, '/pcap-import')
  assert.ok(visit({}))
  assert.ok(!visit({nativeActions:undefined}))
  assert.ok(!visit({ restricted: true }))
  assert.ok(!visit({ numberMask: 'hidden' }))
})

test('PCAP import preserves timestamp precision, and shows SIP headers and bodies within packet boundaries', async () => {
  for (const le of [true, false]) for (const nano of [true, false]) {
    const rows = await readPcap(new Blob([capture([invite, response, rtp], le, nano)]))
    const [a, b, c] = rows
    assert.deepEqual(rows.map(p => p.protocol), ['SIP', 'SIP', 'RTP'])
    assert.equal(a!.ms, 1790000000000)
    assert.equal(a!.fraction, nano ? '000123456' : '123456')
    assert.equal(a!.source, '192.0.2.1:5060')
    assert.equal(a!.destination, '192.0.2.2:5080')
    assert.equal(a!.callId, 'Demo-01')
    assert.match(a!.sipText!, /CSeq: 1 INVITE/)
    assert.equal(a!.sipText, invite.subarray(46).toString())
    assert.equal(b!.sipText, response.subarray(58).toString())
    assert.equal(b!.callId, a!.callId)
    assert.equal(b!.transport, 'TCP')
    assert.equal(b!.code, 486)
    assert.equal(c!.description, 'PT 8 · Seq 42 · SSRC 0x01020304')
  }
})

test('PCAP import displays long SIP messages and ignores Call-ID inside the body',async()=>{
  const text='MESSAGE sip:user@test SIP/2.0\r\nP-Access-Network-Info: 3GPP-E-UTRAN-FDD\r\nX-Long: '+
    'x'.repeat(17000)+'\r\n\r\nCall-ID: body-only\r\n[redacted]'
  const [row]=await readPcap(new Blob([capture([frame(text)])]))
  assert.equal(row?.sipText,text)
  assert.equal(row?.callId,undefined)
})

test('raw IP, Linux SLL and SLL2, RTCP, fragmented and truncated frames', async () => {
  for (const [link, prefix] of [[101, 0], [113, 16], [276, 20]] as const) {
    const header = Buffer.alloc(prefix)
    if (prefix) header.writeUInt16BE(0x800, link === 113 ? 14 : 0)
    const raw = Buffer.concat([header, invite.subarray(18)])
    const [row] = await readPcap(new Blob([capture([raw], true, false, link)]))
    assert.equal(row!.callId, 'Demo-01')
  }
  const frag = Buffer.from(invite)
  frag[24] = 0x20
  const frames = [frag, frame(Buffer.from('80c9000101020304','hex')), ...Array.from({ length: 48 }, (_, n) => invite.subarray(0, n))]
  const rows = await readPcap(new Blob([capture(frames)]))
  assert.equal(rows[1]!.protocol, 'RTCP')
  assert.ok(rows.every(p => !p.sipText))
})

test('IPv6 UDP decoding stays within the declared datagram and ignores trailing bytes', async () => {
  const ip = Buffer.alloc(40)
  ip[0] = 0x60
  ip[6] = 17
  ip[23] = 1
  ip[39] = 2
  const udp = invite.subarray(38)
  ip.writeUInt16BE(udp.length, 4)
  const raw = Buffer.concat([ip, udp])
  const short = Buffer.from(raw)
  short.writeUInt16BE(8, 44)
  const [a, b] = await readPcap(new Blob([capture([raw, short], true, false, 229)]))
  assert.equal(a!.source, '[0:0:0:0:0:0:0:1]:5060')
  assert.equal(a!.protocol, 'SIP')
  assert.equal(b!.protocol, 'UDP')
  assert.equal(b!.callId, undefined)
})

test('rejects empty, broken, unsupported or excessive files and honours cancellation', async () => {
  const read = (file: Buffer<ArrayBuffer>) => readPcap(new Blob([file]))
  for (const file of [Buffer.alloc(0), capture([])]) await assert.rejects(read(file), /нет пакетов/)
  for (const file of [Buffer.from('0a0d0d0a', 'hex'), capture([invite], true, false, 127)])
    await assert.rejects(read(file), /не поддерживается/)
  const good = capture([invite])
  for (const n of [1, 8, 25, 39, good.length - 1]) await assert.rejects(read(good.subarray(0, n)), /повреждён/)
  for (const [pos, value] of [[16, 1], [28, 1000000], [36, 1]] as const) {
    const bad = Buffer.from(good)
    bad.writeUInt32LE(value, pos)
    await assert.rejects(read(bad), /повреждён/)
  }
  await assert.rejects(readPcap(new Blob([new ArrayBuffer(maxBytes + 1)])), /32 МиБ/)
  await assert.rejects(read(capture(Array(100001).fill(Buffer.alloc(0)))), /100 000/)
  await assert.rejects(readPcap(new Blob([good]), AbortSignal.abort()), { name: 'AbortError' })
})
