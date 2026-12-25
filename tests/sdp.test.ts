import assert from 'node:assert/strict'
import test from 'node:test'
import type { SipMessage } from '../shared/sipFlow.ts'
import { commonFormats, compareStream, exchanges, parseSdp } from '../shared/sdp.ts'

const body = 'v=0\nc=IN IP4 192.0.2.1\nm=audio 4050 RTP/AVP 111 8 9\na=rtpmap:111 opus/48000/2\na=ptime:20'
const reply = 'v=0\nc=IN IP4 192.0.2.2\nm=audio 7000 RTP/AVP 102\na=rtpmap:102 OPUS/48000/2'
function sip(code: number | null, overrides: Partial<SipMessage> = {}): SipMessage {
  return { time: 0, method: 'INVITE', label: '', from: code ? 'b' : 'a', to: code ? 'a' : 'b', code,
    transport: 'UDP', repeated: false, truncated: false, cseq: '1', sdp: true, body: code ? reply : body,
    headers: 'Call-ID: test\nFrom: a;tag=1\nTo: b' + (code ? ';tag=2' : ''), ...overrides }
}
const ab = { direction: 4, destination: '192.0.2.2', dport: 7000, payload: 316 }
const ba = { direction: 8, destination: '192.0.2.1', dport: 4050, payload: 316 }
const match = { address: true, port: true, codec: true }

test('SDP inherits session attributes, respects media scope and matches formats independently of PT', () => {
  const [a,b] = parseSdp(body.replace('m=audio','a=sendonly\nm=audio') +
    '\na=recvonly\nm=video 9000 RTP/AVP 111\nc=IN IP6 2001:db8::1\na=rtpmap:111 H264/90000')
  assert.equal(a!.mode,'recvonly')
  assert.equal(a!.ptime,'20')
  assert.equal(a!.formats[1]!.value,'PCMA/8000')
  assert.equal(b!.mode,'sendonly')
  assert.equal(b!.address,'2001:db8::1')
  assert.equal(b!.formats[0]!.value,'H264/90000')
  assert.equal(b!.ptime,'')
  assert.deepEqual(commonFormats(a!,parseSdp(reply)[0]!),['OPUS/48000/2'])
  assert.deepEqual(commonFormats(a!,parseSdp(reply.replace('/2','/1'))[0]!),[])
})

test('SDP keeps early and final answers, ignores retransmissions, follows a reversed re-INVITE', () => {
  const reverse = { cseq:'2', headers:'Call-ID: test\nFrom: b;tag=2\nTo: a;tag=1' }
  const rows = exchanges([sip(null), sip(null,{ repeated:true }), sip(183), sip(200), sip(200,{ repeated:true }),
    sip(null,{ ...reverse, from:'b', to:'a', body:reply }), sip(200,{ ...reverse, from:'a', to:'b', body })])
  assert.deepEqual(rows.map(e => e.code),[183,200,200])
  assert.equal(rows[1]!.dialog, rows[2]!.dialog)
  assert.equal(rows[2]!.reinvite,true)
  assert.equal(rows[2]!.offer!.side,'B')
  assert.equal(rows[2]!.answer!.packet,6)
  for (const row of rows) {
    assert.deepEqual(compareStream(row,0,ab),match)
    assert.deepEqual(compareStream(row,0,ba),match)
  }
  assert.deepEqual(compareStream(rows[0]!,0,{ ...ab, destination:'198.51.100.1', dport:42, payload:8 }),
    {address:false,port:false,codec:false})
})

test('G.726 from the sensor matches the SDP names with a bit rate', () => {
  const pair = (name: string) => exchanges([sip(null,{ body:body.replace('opus/48000/2',name+'/8000') }),
    sip(200,{ body:reply.replace('OPUS/48000/2',name+'/8000') })])[0]!
  assert.deepEqual(compareStream(pair('G726-32'),0,{ ...ab, payload:353 }),match)
  assert.deepEqual(compareStream(pair('AAL2-G726-16'),0,{ ...ab, payload:355 }),match)
  assert.equal(compareStream(pair('G726-32'),0,{ ...ab, payload:355 })!.codec,false)
  assert.equal(compareStream(pair('G726-48'),0,{ ...ab, payload:353 })!.codec,false)
  assert.equal(compareStream(pair('G722'),0,{ ...ab, payload:353 })!.codec,false)
})

test('SDP handles delayed offers, UPDATE and separate SIP branches without guessing missing data', () => {
  const late = exchanges([sip(null,{ sdp:false,body:'' }),sip(200),
    sip(null,{ method:'ACK',headers:'Call-ID: test\nFrom: a;tag=1\nTo: b;tag=2' })])[0]!
  assert.equal(late.offer!.message.code,200)
  assert.equal(late.answer!.message.method,'ACK')
  assert.deepEqual(compareStream(late,0,ba), match)
  const rows = exchanges([sip(null),sip(200,{ headers:'Call-ID: other' }),sip(200,{cseq:'2'}),
    sip(null,{method:'UPDATE'}),sip(200,{method:'UPDATE'})])
  assert.equal(rows.length,4)
  assert.equal(rows[0]!.answer,undefined)
  assert.equal(rows[1]!.offer,undefined)
  assert.equal(rows[2]!.offer,undefined)
  assert.equal(rows[3]!.answer!.message.method,'UPDATE')
  assert.equal(exchanges([sip(null), sip(488,{sdp:false})])[0]!.code,488)
})

test('SDP skips inactive, rejected, missing, truncated and unknown RTP directions', () => {
  for (const s of [reply+'\na=inactive',reply.replace('7000','0'),reply.replace('192.0.2.2','0.0.0.0'),reply+'\na=sendonly']) {
    assert.equal(compareStream(exchanges([sip(null),sip(200,{body:s})])[0]!,0,ab),undefined)
  }
  const row = exchanges([sip(null),sip(200,{body:reply+'\na=recvonly'})])[0]!
  assert.deepEqual(compareStream(row,0,ab),match)
  assert.equal(compareStream(row,0,ba),undefined)
  assert.equal(compareStream(row,0,{...ab,direction:null}),undefined)
  assert.equal(compareStream(row,0,{...ab,payload:10001})!.codec,undefined)
  const mismatch = exchanges([sip(null),sip(200,{ body:reply.replace('AVP 102','AVP 0') })])[0]!
  assert.equal(compareStream(mismatch,0,ab)!.codec,false)
  const multi = exchanges([sip(null,{body:body+'\nm=audio 4052 RTP/AVP 8'}),
    sip(200,{body:reply+'\nm=audio 7002 RTP/AVP 8'})])[0]!
  const second = { ...ab, dport:7002, payload:8 }
  assert.equal(compareStream(multi,0,second),undefined)
  assert.deepEqual(compareStream(multi,1,second),match)
  assert.equal(compareStream(exchanges([sip(null),sip(200,{truncated:true})])[0]!,0,ab),undefined)
  assert.equal(compareStream(exchanges([sip(200)])[0]!,0,ab),undefined)
})

test('T.38 is an image format over UDPTL, never an audio PT',()=>{
  const [fax,audio]=parseSdp('m=image 3200 udptl t38\nm=audio 3400 RTP/AVP t38')
  assert.equal(fax!.formats[0]!.value,'T.38')
  assert.equal(audio!.formats[0]!.value,'')
})
