import assert from 'node:assert/strict'
import test from 'node:test'
import { datagram, frame, header } from './media-fixtures.ts'
import { parseSipCapture } from '../server/utils/sip-flow.ts'
import { sniffPacket } from '../server/utils/sniffer-feed.ts'
import { SnifferPcap } from '../server/utils/sniffer-pcap.ts'
import { combineFlows, filterCapture } from '../shared/sipFlow.ts'
import { captureOptions } from '../shared/sniffer.ts'

// Model both Ethernet captures of the same exchange, including a retransmission.
function packet(method:string, us:number, source:'local'|'hep'|'unknown') {
  const body=method==='INVITE' ? 'v=0\r\nc=IN IP4 192.0.2.1\r\nm=audio 8000 RTP/AVP 0\r\n' : ''
  const sip=method+' sip:200@example.org SIP/2.0\r\nCall-ID: example\r\nCSeq: 1 '+method+'\r\n'+
    (body?'Content-Type: application/sdp\r\n':'')+'Content-Length: '+body.length+'\r\n\r\n'+body
  const bytes=datagram(Buffer.from(sip))
  bytes.set([192,0,2,1,192,0,2,2],26)
  bytes.writeUInt16BE(5060,36)
  if(source==='local') bytes[0]=bytes[6]=2
  else {
    bytes.writeUInt32BE(0,18)
    bytes[22]=source==='hep'?50:64
  }
  return frame(us,bytes)
}

test('CDR and live PCAP preserve SIP endpoints, payloads and capture source without a running sensor',()=>{
  const methods=['INVITE','INVITE','OPTIONS','BYE']
  const original=parseSipCapture(Buffer.concat([header,...methods.map((m,i)=>packet(m,i,'local'))]))!
  const relay=methods.map((m,i)=>packet(m,i,'hep'))
  const cdr=parseSipCapture(Buffer.concat([header,relay[0]!,relay[1]!,relay[3]!]))!
  assert.equal(filterCapture(cdr.messages,'hep').length,3)
  assert.equal(cdr.messages.filter(m=>m.sdp).length,2)
  const archive=new SnifferPcap()
  const options=captureOptions.parse({sensor:1,ip:'192.0.2.1',port:5060,number:'',type:'',seconds:60})
  const marker=Buffer.from('#')
  const rows=relay.flatMap(record=>sniffPacket(Buffer.concat([marker,header,record,marker]),0,options,archive))
  assert.deepEqual(filterCapture(rows,'hep').map(row=>row.method),methods)
  assert.equal(archive.count,methods.length)
  assert.deepEqual(archive.file()!.subarray(24),Buffer.concat(relay))
  const signatures=(flow:typeof original)=>flow.messages.map(({from,to,transport,headers})=>({from,to,transport,headers}))
  assert.deepEqual(signatures(parseSipCapture(archive.file()!)!),signatures(original))
  const other=parseSipCapture(Buffer.concat([header,packet('INVITE',0,'unknown'),relay[1]!,relay[3]!]))!
  const mixed=combineFlows([{leg:'local',flow:original},{leg:'relay',flow:other}]).messages
  assert.equal(filterCapture(mixed,'local').length,4)
  assert.equal(filterCapture(mixed,'hep').length,2)
  assert.equal(filterCapture(mixed,'unknown').length,1)
})
