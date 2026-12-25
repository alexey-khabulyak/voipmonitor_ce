import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChannelOrder, convert, audioTypes, linearSample, parseRtp } from '../ops/media/audio.ts'
import { Unsupported } from '../ops/media/capture.ts'
import { datagram, endpoints, frame, header, words } from './media-fixtures.ts'

const stream = (direction: number, ssrc: number) => ({ ...endpoints,direction,ssrc })
const a = stream(4,17), b = stream(8,24)
test('WAV order requires two uniquely identified streams with opposite directions', () => {
  for (const [rows,expected] of [[[a,b],'AB'],[[stream(8,17),stream(4,24)],'BA'],
    [[a,b,b],''],[[a],''],[[a,stream(4,24)],'']] as const) {
    const order = new ChannelOrder([...rows])
    order.add(0,a)
    assert.equal(order.result(),'')
    order.add(1,b)
    assert.equal(order.result(),expected)
    order.add(1,{ ...b,dport:5000 })
    assert.equal(order.result(),'')
  }
})

test('reorder before decoding, including the first packet, sequence wrap and duplicates', t=>{
  const audio=render(t,[audioPacket(0,0,960,2),audioPacket(14,65535,0,1),
    audioPacket(40,2,2880,4),audioPacket(55,1,1920,3),audioPacket(59,1,1920,9),audioPacket(80,3,3840,5)])
  assert.deepEqual(audio.decoded,[1,2,3,4,5])
  assert.equal(audio.frames,1600)
  assert.deepEqual([0,20,40,60,80].map(audio.at),[1000,2000,3000,4000,5000])
})

test('reorder by source, leave silence for a late packet outside the bounded window', t=>{
  const audio=render(t,[audioPacket(0,1,0,1),audioPacket(10,9,960,9,22),audioPacket(40,3,1920,3),
    audioPacket(50,8,0,8,22),audioPacket(180,10,8640,10),audioPacket(185,2,960,2)])
  assert.deepEqual(audio.decoded,[1,8,3,9,10])
  assert.equal(audio.at(10),9000)
  assert.equal(audio.at(35),9000)
  assert.equal(audio.at(80),0)
  assert.equal(audio.at(180),10000)
})

test('resync forward and backward RTP jumps without skipping audio or inserting a false pause', t=>{
  for (const jump of [-96000,96000,-4800,24000]) {
    const packets=[]
    for (let i=0;i<130;i++) packets.push(audioPacket(i*20,i,(i+1)*960+(i>=110?jump:0),i===110?2:1))
    const audio=render(t,packets)
    assert.equal(audio.frames,130*320)
    assert.equal(audio.decoded.length,130)
    assert.equal(audio.at(2200),2000)
  }
})

test('retain actual silence, modest jitter and timestamp wrap on advancing sequence numbers',t=>{
  const audio=render(t,[audioPacket(0,65534,0xfffffc40,1),audioPacket(36,65535,0,2),
    audioPacket(2040,0,96960,3),audioPacket(2060,1,97920,4)])
  assert.equal(audio.at(20),2000)
  assert.equal(audio.at(2020),0)
  assert.equal(audio.at(2040),3000)
  assert.equal(audio.at(2060),4000)
})

test('RTP parser matches both endpoints and the WAV side', () => {
  const packet = datagram(Buffer.concat([words(0x806f0001,960,42),Buffer.from('data')]))
  for (const [sensor,side] of [['0.0.0.1',1],['0.0.0.2',0]] as const) {
    assert.deepEqual(parseRtp(packet,new Map([[111,'opus']]),sensor),{
      side,encoding:'opus',identity:{ ...endpoints,ssrc:42 },sequence:1,timestamp:960,payload:Buffer.from('data'),
    })
  }
  assert.equal(parseRtp(packet,new Map([[111,'opus']]),'0.0.0.3'),undefined)
  const remote=new ChannelOrder([stream(8,42)])
  assert.equal(parseRtp(packet,new Map([[111,'opus']]),'0.0.0.3',remote)?.side,1)
  for(const rows of [[stream(4,43)],[stream(4,42),stream(8,42)],[{...stream(4,42),sport:1}]])
    assert.equal(parseRtp(packet,new Map([[111,'opus']]),'0.0.0.3',new ChannelOrder(rows)),undefined)
  assert.equal(parseRtp(packet,new Map([[112,'opus']]),'0.0.0.2'),undefined)
})

const sdp = 'a=rtpmap:111 opus/48000/2\r\n'
test('SDP rejects encrypted calls and unsupported audio mappings', () => {
  for (const value of ['m=audio 20 RTP/SAVPF 111\r\n'+sdp,'a=rtpmap:111 G729/16000','a=rtpmap:9 opus/48000'])
    assert.throws(() => audioTypes([header,frame(1,Buffer.from(value))]),Unsupported)
  // A best-effort SRTP offer answered with the plain profile is an ordinary call.
  const offer = 'INVITE sip:b@host SIP/2.0\r\n\r\nm=audio 5000 RTP/AVP 111\r\n'+sdp+'m=audio 5002 RTP/SAVP 111\r\n'
  const plain = 'SIP/2.0 200 OK\r\n\r\nm=audio 4000 RTP/AVP 111\r\n'+sdp+'m=audio 0 RTP/SAVP 111\r\n'
  assert.deepEqual([...audioTypes([header,frame(1,Buffer.from(offer)),frame(2,Buffer.from(plain))])],[[111,'opus']])
  const accepted = 'SIP/2.0 200 OK\r\n\r\nm=audio 0 RTP/AVP 111\r\nm=audio 4002 RTP/SAVP 111\r\n'+sdp
  assert.throws(() => audioTypes([header,frame(1,Buffer.from(offer)),frame(2,Buffer.from(accepted))]),Unsupported)
  // Without any answer the offer alone is not evidence of plain media.
  assert.throws(() => audioTypes([header,frame(1,Buffer.from(offer))]),Unsupported)
})

test('static and negotiated G.722, GSM and G.729 mappings do not override conflicting payloads',()=>{
  const body='m=audio 8000 RTP/AVP 3 9 18 98 99 100\r\na=rtpmap:98 GSM/8000\r\na=rtpmap:99 G722/8000\r\na=rtpmap:100 G729/8000\r\n'
  assert.deepEqual([...audioTypes([header,frame(1,Buffer.from(body))])],[[3,'gsm'],[9,'g722'],[18,'g729'],[98,'gsm'],[99,'g722'],[100,'g729']])
  assert.equal(audioTypes([header,frame(1,Buffer.from(body+'a=rtpmap:100 opus/48000'))]).has(100),false)
})
test('stereo PCM preserves gaps, duplicates, timestamp wrap, SSRC changes and channel order', t => {
  const folder = mkdtempSync(join(tmpdir(),'media-test-'))
  t.after(() => rmSync(folder,{recursive:true,force:true}))
  const packet = (time: number, ts: number, ssrc: number, value: number) => {
    const bytes = datagram(Buffer.concat([words(0x806f0001,ts,ssrc),Buffer.from([value,0])]))
    if (ssrc === 24) words(2,1).copy(bytes,26)
    return frame(time,bytes)
  }
  const order = new ChannelOrder([a,{ ...b,source:b.destination,destination:b.source },stream(4,30)])
  let closed = 0
  const wav = Buffer.concat([...convert(folder,'0.0.0.2',[header,frame(0,Buffer.from(sdp))],
    [header,packet(0,0xfffffffd,17,1),packet(0,0xfffffffd,17,9),packet(63,0,24,2),
      packet(125,3,17,3),packet(188,3,30,4)],order,
    () => ({ pcm:payload => payload, close() { closed++ } }))])
  assert.equal(order.result(),'AB')
  assert.equal(closed,3)
  assert.equal(wav.toString('ascii',0,4),'RIFF')
  assert.equal(wav.readUInt32LE(4),wav.length-8)
  assert.equal(wav.readUInt32LE(24),16000)
  assert.equal(wav.readUInt32LE(40),16)
  assert.deepEqual(wav.subarray(44),Buffer.from([1,0,0,0,0,0,2,0,3,0,0,0,4,0,0,0]))
})

test('G.711 companding extremes, static/dynamic PTs and payload conflicts',()=>{
  assert.deepEqual([0xd5,0x55,0xaa,0x2a].map(b=>linearSample(b,'pcma')),[8,-8,32256,-32256])
  assert.deepEqual([0xff,0,128].map(b=>linearSample(b,'pcmu')),[0,-32124,32124])
  const sdp='m=audio 2000 RTP/AVP 0 8 100 101\r\na=rtpmap:100 PCMA/8000\r\na=rtpmap:101 PCMU/8000\r\na=rtpmap:101 opus/48000/2'
  assert.deepEqual([...audioTypes([header,frame(1,Buffer.from(sdp))])],[[0,'pcmu'],[8,'pcma'],[100,'pcma']])
})
test('G.711 audio switches codec on the same SSRC and preserves silence',t=>{
  const dir=mkdtempSync(join(tmpdir(),'g711-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const sip=[header,frame(0,Buffer.from('m=audio 2000 RTP/AVP 0 8\r\n'))]
  const packets=[header,frame(0,datagram(Buffer.concat([words(0x80000001,0,42),Buffer.from([0])]))),
    frame(250,datagram(Buffer.concat([words(0x80080002,2,42),Buffer.from([0xd5])]))) ]
  const wav=Buffer.concat([...convert(dir,'0.0.0.2',sip,packets)])
  assert.deepEqual(Array.from({length:6},(_,i)=>wav.readInt16LE(44+4*i)),[-32124,-32124,0,0,8,8])
})

function audioPacket(ms:number, seq:number, ts:number, value:number, ssrc=17, port=6001) {
  const bytes=datagram(Buffer.concat([words(0x806f0000 | seq,ts>>>0,ssrc),Buffer.from([value])]))
  bytes.writeUInt16BE(port,34)
  return frame((ms%1000)*1000,bytes,bytes.length,10+Math.floor(ms/1000))
}

function render(t:import('node:test').TestContext, packets:Buffer[]) {
  const dir=mkdtempSync(join(tmpdir(),'rtp-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  let opened=0, closed=0
  const decoded:number[]=[]
  const wav=Buffer.concat([...convert(dir,'0.0.0.2',[header,frame(0,Buffer.from(sdp))],[header,...packets],undefined,()=>{
    opened++
    return { pcm(payload) {
      const value=payload.readInt8()
      decoded.push(value)
      const sample=Buffer.alloc(2)
      sample.writeInt16LE(value*1000)
      return Buffer.alloc(640,sample)
    }, close(){closed++} }
  })])
  assert.equal(closed,opened)
  return {opened,decoded,frames:(wav.length-44)/4,at:(ms:number)=>wav.readInt16LE(44+ms*16*4)}
}

test('overlapping sources mix on the same timeline and keep independent decoder state', t=>{
  for (const [ssrc,port] of [[18,6001],[17,6002]] as const) {
    const packets=[]
    for(let i=0;i<50;i++) {
      packets.push(audioPacket(i*20,i,i*960,22),audioPacket(i*20,i,42000+i*960,i?2:22,ssrc,port))
    }
    const audio=render(t,packets)
    assert.equal(audio.frames,16000)
    assert.equal(audio.opened,2)
    assert.equal(audio.at(0),32767)
    assert.equal(audio.at(999),24000)
  }
})
