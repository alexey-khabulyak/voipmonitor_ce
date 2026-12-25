import assert from 'node:assert/strict'
import test from 'node:test'
import { isSipOnlyCapture, parseSipCapture } from '../server/utils/sip-flow.ts'
import { filterCapture } from '../shared/sipFlow.ts'
import { matchMessageFile } from '../server/utils/message-file.ts'
import type { StoredMessage } from '../server/utils/message-query.ts'
import { matchesRegistration } from '../server/utils/registration-file.ts'

const header = Buffer.from('d4c3b2a1020004000000000000000000ffff000001000000', 'hex')
function packet(text: string, us: number, reverse = false, tcp = false) {
  const payload = Buffer.from(text)
  const data = Buffer.alloc(16 + 18 + 20 + (tcp ? 20 : 8) + payload.length)
  data.writeUInt32LE(1800000000)
  data.writeUInt32LE(us, 4)
  data.writeUInt32LE(data.length - 16, 8)
  data.writeUInt32LE(data.length - 16, 12)
  data.writeUInt16BE(0x8100, 28)
  data.writeUInt16BE(0x0800, 32)
  data[34] = 0x45
  data.writeUInt16BE(data.length - 34, 36)
  data[43] = tcp ? 6 : 17
  data.set(reverse ? [192,0,2,2,192,0,2,1] : [192,0,2,1,192,0,2,2], 46)
  data.writeUInt16BE(reverse ? 5080 : 5060, 54)
  data.writeUInt16BE(reverse ? 5060 : 5080, 56)
  if (tcp) data[66] = 0x50
  else data.writeUInt16BE(data.length - 54, 58)
  payload.copy(data, data.length - payload.length)
  return data
}
const invite = 'INVITE sip:100@example.org SIP/2.0\r\nCSeq: 11 INVITE\r\nContent-Length: 0\r\n\r\n'
test('SIP-only PCAP rejects mixed media, fragments and a corrupt tail before download',()=>{
  const sip=packet(invite,1)
  const tcp=packet(invite+invite,2,false,true)
  const rtp=packet('voice data',3)
  rtp[62]=0x80
  const fragment=Buffer.from(sip)
  fragment[40]=0x20
  assert.ok(isSipOnlyCapture(Buffer.concat([header,sip,tcp])))
  for(const extra of [rtp,fragment,Buffer.alloc(1),packet(invite+'extra',4),tcp.subarray(0,-1)]) {
    assert.equal(isSipOnlyCapture(Buffer.concat([header,sip,extra])),false)
  }
  assert.equal(isSipOnlyCapture(header),false)
})

test('CDR diagram keeps only a redacted status or method for ambiguous line breaks',()=>{
  for(const sep of ['\n','\r']) {
    const data=Buffer.concat([header,packet('SIP/2.0 200 secret\r\nVia: hidden'+sep+'Authorization: private\r\n\r\n',0)])
    const flow=parseSipCapture(data,false,'en',false,true)!
    assert.equal(flow.messages[0]?.code,200)
    assert.equal(flow.messages[0]?.headers,'[redacted]')
    assert.ok(flow.partial)
    assert.doesNotMatch(JSON.stringify(flow),/secret|private|Via|Authorization/)
    assert.equal(isSipOnlyCapture(data),false)
    assert.equal(parseSipCapture(data)?.messages.length,0)
  }
})

test('SIP flow joins only consecutive TCP segments, preserving first-frame metadata and strict file checks',()=>{
  const text=invite.replace('Length: 0','Length: 5')+'hello'
  function segment(start:number,end:number,us:number) {
    const data=packet(text.slice(start,end),us,false,true)
    data.writeUInt32BE((0xfffffff0+start)>>>0,58)
    return data
  }
  const parts=[segment(0,20,1),segment(20,text.length-2,2),segment(text.length-2,text.length,3)]
  const data=Buffer.concat([header,...parts])
  const flow=parseSipCapture(data)!
  assert.equal(flow.messages.length,1)
  assert.equal(flow.messages[0]?.frameNumber,1)
  assert.equal(flow.messages[0]?.method,'INVITE')
  assert.equal(flow.messages[0]?.truncated,false)
  assert.equal(flow.partial,false)
  assert.equal(isSipOnlyCapture(data),false)
  const gap=parseSipCapture(Buffer.concat([header,parts[0]!,parts[2]!]))!
  assert.ok(gap.partial && gap.skipped)
  assert.deepEqual(gap.messages,[])
})

test('URI masking handles long unbroken fields, multiple contacts and host ports',()=>{
  const text='SIP/2.0 200 OK\r\nContact: <SIPS:user:private@example.org:5061>, <sip:b:pass@test>, <sip:node:5060>\r\n'+
    'Route: <sip:alice@example.org?token=hidden>\r\nUser-Agent: '+'sip:name:'.repeat(6000)+'\r\n\r\n'
  const result=parseSipCapture(Buffer.concat([header,packet(text,10)]))!
  const line=result.messages[0]!.headers
  assert.ok(line.includes('<SIPS:user:***@example.org:5061>, <sip:b:***@test>, <sip:node:5060>'))
  assert.ok(line.includes('<sip:alice@example.org?***>'))
  assert.ok(line.endsWith('sip:name:'.repeat(6000)))
  assert.doesNotMatch(line,/private|pass|token|hidden/)
})
test('URI masking covers a password that follows user parameters',()=>{
  const text='SIP/2.0 200 OK\r\nContact: <sip:alice;phone-context=example:secret@example.org>, <sip:+100;ext=5@test:5060>\r\n\r\n'
  const line=parseSipCapture(Buffer.concat([header,packet(text,10)]))!.messages[0]!.headers
  assert.ok(line.includes('<sip:alice;phone-context=example:***@example.org>, <sip:+100;ext=5@test:5060>'))
  assert.doesNotMatch(line,/secret/)
})

test('ambiguous SIP and SDP line boundaries never expose hidden fields in either mode',()=>{
  const sip='SIP/2.0 200 OK\r\nVia: example'
  const sdp='SIP/2.0 200 OK\r\nContent-Type: application/sdp\r\n\r\nv=0\r\ns=Meeting'
  for(const strict of [false,true]){
    for(const sep of ['\n','\r','\u0085','\u2028','\u2029']){
      for(const text of [sip+sep+'Authorization: private\r\n\r\n',sdp+sep+'a=crypto:private']){
        const flow=parseSipCapture(Buffer.concat([header,packet(text,1)]),false,'en',strict)
        assert.doesNotMatch(JSON.stringify(flow),/private/)
        if(text.startsWith(sip)||sep!=='\n') {
          if(strict) assert.equal(flow,null)
          else { assert.equal(flow?.skipped,1); assert.equal(flow.messages.length,0) }
        } else assert.equal(flow?.messages[0]?.body,'v=0\ns=Meeting\n[redacted]')
      }
    }
  }
  const mixed=Buffer.concat([header,packet(sip+'\nProxy-Authorization: private\r\n\r\n',1),packet(invite,2)])
  const result=parseSipCapture(mixed)!
  assert.equal(result.skipped,1)
  assert.equal(result.messages.length,1)
  assert.equal(result.messages[0]?.method,'INVITE')
})

test('classify per SIP message without losing other hops, retransmissions or uncertain frames',()=>{
  const local = packet(invite,100)
  local.set([2,0,0,0,0,1,2,0,0,0,0,2],16)
  const synthetic = (us:number,tcp=false) => {
    const tagged = packet(invite,us,false,tcp)
    const raw = Buffer.concat([tagged.subarray(0,28),tagged.subarray(32)])
    raw.writeUInt32LE(raw.length-16,8)
    raw.writeUInt32LE(raw.length-16,12)
    raw[38]=50
    return raw
  }
  const odd=synthetic(400)
  odd[38]=64
  const mixed=synthetic(500)
  mixed[16]=2
  const input=Buffer.concat([header,local,synthetic(200),synthetic(300,true),odd,mixed,packet(invite,600)])
  const rows=parseSipCapture(input)!.messages
  assert.deepEqual(rows.map(row=>row.captureSource),['local','hep','hep','unknown','unknown','unknown'])
  assert.equal(filterCapture(rows,'local').length,1)
  assert.deepEqual(filterCapture(rows,'hep').map(row=>row.transport),['UDP','TCP'])
  assert.equal(filterCapture(rows,'unknown').length,3)
  assert.equal(filterCapture([{...rows[0]!,captureSource:undefined}],'unknown').length,1)
  assert.equal(filterCapture(rows,'all').length,6)
  assert.equal(rows[1]!.repeated,true)
})

const ok = 'SIP/2.0 200 OK\r\nCSeq: 11 INVITE\r\nl: 0\r\n\r\n'
test('SIP message captures verify time, parties, Call-ID and CSeq before exposing masked headers or PCAP',()=>{
  const text='MESSAGE sip:200@example.org SIP/2.0\r\nCall-ID: lab@demo\r\nCSeq: 11 MESSAGE\r\nAuthorization: private\r\nContent-Type: text/plain\r\nContent-Length: 6\r\n\r\nsecret'
  const stamp=1800000000000123
  const row={method:'MESSAGE',time:new Date(stamp/1000).toISOString().slice(0,19).replace('T',' '),
    reference:'lab@demo',source:'192.0.2.1',destination:'192.0.2.2'} as StoredMessage
  const bytes=Buffer.concat([header,packet(text,123)])
  const result=matchMessageFile(bytes,row)
  assert.equal(result?.length,1)
  assert.doesNotMatch(JSON.stringify(result),/private|secret|body/)
  assert.equal(matchMessageFile(bytes,{...row,reference:'other'}),undefined)
  const at=(us:number,time:string)=>matchMessageFile(Buffer.concat([header,packet(text,us)]),{...row,time})
  assert.equal(at(999999,row.time)?.length,1)
  assert.equal(at(123499,row.time+'.123')?.length,1)
  assert.equal(at(123500,row.time+'.123'),undefined)
  assert.equal(at(123500,row.time+'.124')?.length,1)
  assert.equal(at(123501,row.time+'.123501')?.length,1)
  assert.equal(at(123500,row.time+'.123501'),undefined)
  const next=new Date(stamp/1000+1000).toISOString().slice(0,23).replace('T',' ')
  assert.equal(at(999500,next)?.length,1)
  assert.equal(at(999499,next),undefined)
  const opts={...row,method:'OPTIONS',sport:5060,dport:5080,cseq:11,micros:String(stamp)} as StoredMessage
  const probe=Buffer.concat([header,packet(text.replaceAll('MESSAGE','OPTIONS'),123)])
  assert.equal(matchMessageFile(probe,opts)?.length,1)
  for(const change of [{source:'192.0.2.5'},{cseq:0},{dport:5060},{micros:String(stamp+1)}])
    assert.equal(matchMessageFile(probe,{...opts,...change}),undefined)
  assert.equal(matchMessageFile(Buffer.concat([probe,packet(text,124)]),opts),undefined)
})
test('scoped SIP history rejects mixed subscribers, ambiguous headers, extra data and different transactions',()=>{
  const stamp=1800000000000123
  const row={method:'MESSAGE',time:new Date(stamp/1000).toISOString().slice(0,19).replace('T',' '),
    reference:'lab@demo',source:'192.0.2.1',destination:'192.0.2.2',caller:'1001',called:'2002'} as StoredMessage
  const fields='i: lab@demo\r\nCSeq: 11 MESSAGE\r\nFrom: <sip:1001@test>;tag=1\r\nt: sip:2002@test\r\nContent-Length: 0\r\n\r\n'
  const start='MESSAGE sip:2002@test SIP/2.0\r\n'
  const reply='SIP/2.0 200 OK\r\n'+fields
  const request=packet(start+fields,123)
  const capture=(response:string)=>Buffer.concat([header,request,packet(response,124,true)])
  assert.equal(matchMessageFile(capture(reply),row,true)?.length,2)
  for(const other of [reply.replace('2002','2003'),reply.replace('1001','1002'),reply.replace('11','12'),
    reply.replace('t:','To: sip:1001@test\r\nt:'),reply.replace('i:','Call-ID: lab@demo\r\ni:'),
    reply.replace('11 MESSAGE','11 MESSAGE\r\nCSeq: 11 MESSAGE'),reply+start+fields])
    assert.equal(matchMessageFile(capture(other),row,true),undefined)
  const noUser=Buffer.concat([header,packet(start+fields.replace('2002@',''),123)])
  assert.equal(matchMessageFile(noUser,{...row,called:null},true)?.length,1)
  assert.equal(matchMessageFile(noUser,row,true),undefined)
  const missing=Buffer.concat([header,packet(start+fields.replace('t: sip:2002@test\r\n',''),123)])
  assert.equal(matchMessageFile(missing,{...row,called:null},true),undefined)
})

test('REGISTER must match the capture timestamp, method, direction and endpoints', () => {
  const request = packet(invite.replaceAll('INVITE','REGISTER'),123)
  const response = packet(ok.replace('INVITE','REGISTER'),456,true)
  const raw = Buffer.concat([header,request,response])
  const key = '1800000000000123'
  const row = { source:'192.0.2.1:5060', registrar:'192.0.2.2:5080' }
  assert.ok(matchesRegistration(raw,key,row))
  const sip = { toNumber:'1001', fromNumber:'1002', fromDomain:'', fromName:'', contactNumber:'', contactDomain:'', realm:'' }
  const register = (text:string) => text.replaceAll('INVITE','REGISTER').replace('CSeq:', 'To: "Desk" <sip:1001@example.org>;tag=a\r\nCSeq:')
  const valid = Buffer.concat([header,packet(register(invite),123),packet(register(ok),456,true)])
  assert.ok(matchesRegistration(valid,key,row,sip))
  assert.ok(!matchesRegistration(raw,key,row,sip))
  const fallback = { ...sip, toNumber:'' }
  const from = invite.replaceAll('INVITE','REGISTER').replace('CSeq:', 'From: <sip:1002@example.org>\r\nCSeq:')
  assert.ok(matchesRegistration(Buffer.concat([header,packet(from,123)]),key,row,fallback))
  const otherTo = from.replace('CSeq:', 't: sip:1003@example.org\r\nCSeq:')
  assert.ok(!matchesRegistration(Buffer.concat([header,packet(from,123),packet(otherTo,234)]),key,row,fallback))
  assert.ok(!matchesRegistration(Buffer.concat([valid,packet(register(invite).replace('1001@','1002@'),789)]),key,row,sip))
  assert.ok(!matchesRegistration(Buffer.concat([valid,packet(register(ok),789)]),key,row,sip))
  assert.ok(!matchesRegistration(raw,key,{...row,source:'192.0.2.1:5090'}))
  assert.ok(!matchesRegistration(raw,'1800000000000124',row))
  for (const data of [header, raw.subarray(0,-1), Buffer.concat([raw,packet(invite,888)]), Buffer.concat([header,response])])
    assert.ok(!matchesRegistration(data,key,row))
})

test('SIP diagram preserves microseconds, direction, stable order and repeated packets', () => {
  const result = parseSipCapture(Buffer.concat([header,packet(invite,888),packet(invite,123),
    packet(ok,888,true),packet(invite.replace('11','12'),999)]))!
  assert.equal(result.skipped,0)
  assert.deepEqual(result.messages.map(m=>[m.time-1800000000000000,m.label,m.cseq,m.repeated]), [
    [123,'INVITE','11',false],[888,'INVITE','11',true],[888,'200 OK','11',false],[999,'INVITE','12',false],
  ])
  const response = result.messages[2]!
  assert.equal(response.method,'INVITE')
  assert.equal(response.from,'192.0.2.2:5080')
  assert.equal(response.to,'192.0.2.1:5060')
  assert.equal(response.code,200)
  assert.equal(result.messages[0]?.transport,'UDP')
})
test('credentials, folded fields, non-SDP bodies, crypto and INFO stay out of JSON', () => {
  const sdp = 'v=0\r\nm=audio 20000 RTP/AVP 8\r\na=rtpmap:8 PCMA/8000\r\na=crypto:1 secret\r\na=ice-pwd:secret\r\nk=secret\r\n'
  const headers = 'INVITE sip:a:secret@example.net SIP/2.0\r\nCSeq: 1 INVITE\r\nAuthorization: secret\r\n proxy-secret\r\nProxy-Authorization: secret\r\nX-Key: secret\r\nc: application/sdp\r\n\r\n'
  const info = 'INFO sip:100@example.net SIP/2.0\r\nCSeq: 2 INFO\r\nContent-Type: application/dtmf-relay\r\n\r\nSignal=secret\r\n'
  const result = parseSipCapture(Buffer.concat([header,packet(headers+sdp,0),packet(info,1),
    packet(info.replace('application/dtmf-relay','application/sdp') + sdp,2)]))!
  assert.equal(result.messages.length,3)
  assert.doesNotMatch(JSON.stringify(result),/secret|Signal=/i)
  assert.match(result.messages[0]!.body,/PCMA/)
  assert.equal(result.messages[1]!.body,'[скрыто]')
  const en = parseSipCapture(Buffer.concat([header,packet(headers+sdp,0),packet(info,1)]), false, 'en')!
  assert.doesNotMatch(JSON.stringify(en), /secret|Signal=|скрыто/i)
  assert.ok(en.messages[0]!.headers.includes('Authorization: [redacted]'))
  assert.equal(en.messages[1]!.body, '[redacted]')
})
test('truncated capture, empty file, non-SIP, fragments and TCP messages are distinguished', () => {
  assert.equal(parseSipCapture(Buffer.alloc(40)),null)
  assert.equal(parseSipCapture(header)?.messages.length,0)
  const fragment=packet(invite,5)
  fragment.writeUInt16BE(0x2000,40)
  const short=packet(invite.replace('Length: 0','Length: 8'),4)
  const result=parseSipCapture(Buffer.concat([header,fragment,short,packet('other',10),
    packet(invite+ok,11,false,true),packet(ok,20).subarray(0,40)]))!
  assert.equal(result.skipped,2)
  assert.equal(result.partial,true)
  assert.equal(result.messages.length,3)
  assert.ok(result.messages[0]?.truncated)
  assert.equal(result.messages[2]?.transport,'TCP')
  assert.equal(result.messages[2]?.code,200)
})
test('large SIP histories are bounded and reported', () => {
  const message=packet(invite,0)
  const result=parseSipCapture(Buffer.concat([header,...Array(2001).fill(message)]))!
  assert.equal(result.messages.length,2000)
  assert.equal(result.limited,true)
})

test('SIP summaries retain original PCAP numbers and on-wire length after sorting, skips and TCP coalescing',()=>{
  const frame=packet(invite,20)
  frame.writeUInt32LE(740,12)
  const tcp=packet(invite+ok,10,false,true)
  const flow=parseSipCapture(Buffer.concat([header,packet('invalid',1),frame,tcp]))!
  assert.deepEqual(flow.messages.map(m=>m.frameNumber),[3,3,2])
  assert.deepEqual(flow.messages.map(m=>m.wireLength),[tcp.length-16,tcp.length-16,740])
})
