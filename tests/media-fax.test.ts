import test from 'node:test'
import assert from 'node:assert/strict'
import { inflateSync } from 'node:zlib'
import { faxPdf } from '../ops/media/fax.ts'
import { decodeT4 } from '../ops/media/t4.ts'
import { Invalid,Missing,Unsupported } from '../ops/media/capture.ts'
import { datagram,frame,header } from './media-fixtures.ts'

const eol='000000000001'
const blank='01001101100110101' // 1728 white
const ink='0011010100000011001010000110111' // 0 white, 1728 black
function bits(s:string) {
  const b=Buffer.alloc(Math.ceil(s.length/8))
  for(let i=0;i<s.length;i++) if(s[i]==='1') b[i>>3]=b[i>>3]! | (128>>(i&7))
  return b
}
const image=bits(eol+blank+eol+ink+eol.repeat(6))
// Sequence 0 in the wrap tests uses the first microsecond of the capture.
const sip=[header,frame(0,datagram(Buffer.from('INVITE sip:x SIP/2.0\r\n\r\nm=image 4001 udptl t38\r\n')))]
function packet(seq:number,field:number,data?:Buffer) {
  const payload=data ? Buffer.concat([Buffer.from([0,(data.length-1)]),data]) : Buffer.alloc(0)
  return frame(seq,datagram(Buffer.concat([Buffer.from([seq>>8,seq&255,3+payload.length,0xd0,1,field]),payload,Buffer.from([0,0])])))
}

test('RTP and unrelated UDP on the fax port do not advance the UDPTL sequence window',()=>{
  const voice=Buffer.alloc(172,0xff)
  voice.writeUInt16BE(0x8000,0)
  voice.writeUInt16BE(256,2)
  voice.writeUInt32BE(160,4)
  voice.writeUInt32BE(1234,8)
  const rtp=frame(1,datagram(voice))
  const page=packet(1,0xf0,image)
  const expected=faxPdf(sip,[header,page])
  assert.deepEqual(faxPdf(sip,[header,rtp,page]),expected)
  const start=packet(2,0xe0,image.subarray(0,4))
  const end=packet(3,0xf0,image.subarray(4))
  // An otherwise valid indicator with extra bytes, or an invalid recovery choice.
  const junk=frame(2,datagram(Buffer.of(0x7f,0xfe,1,0,0,0,1)))
  const bad=frame(2,datagram(Buffer.of(0x7f,0xfd,1,0,1,0)))
  // This RTP timestamp and SSRC resemble a T.4 field followed by a broken backup.
  voice.writeUInt16BE(0x04d0,2)
  voice.writeUInt32BE(0x01531000,4)
  voice.writeUInt32BE(0x01000000,8)
  const ambiguous=frame(2,datagram(voice))
  for(const noise of [rtp,junk,bad,ambiguous]) {
    assert.deepEqual(faxPdf(sip,[header,start,noise,end]),expected)
    assert.throws(()=>faxPdf(sip,[header,noise]),Missing)
  }
  // 0x80 in the first byte can also be the high byte of a real UDPTL sequence number.
  assert.deepEqual(faxPdf(sip,[header,packet(0x8000,0xf0,image)]),expected)
})

test('reuse of an audio port only admits fax packets from the T.38 offer onwards',()=>{
  const sdp=(time:number,line:string)=>frame(time,datagram(Buffer.from('INVITE sip:x SIP/2.0\r\n\r\n'+line+'\r\n')))
  const signals=[header,sdp(1,'m=audio 4001 RTP/AVP 0'),sdp(3,'m=image 4001 udptl t38')]
  const early=packet(2,0xf0,image)
  const page=packet(3,0xf0,image)
  assert.deepEqual(faxPdf(signals,[header,early,page]),faxPdf(sip,[header,page]))
  assert.throws(()=>faxPdf(signals,[header,early]),Missing)
})

test('UDPTL with FEC keeps the primary IFP without treating parity as a backup',()=>{
  const page=packet(1,0xf0,image)
  const payload=page.subarray(16+datagram(Buffer.alloc(0)).length,-2)
  const fec=frame(1,datagram(Buffer.concat([payload,Buffer.of(128,1,2,1,3,1,2,3)])))
  assert.deepEqual(faxPdf(sip,[header,fec]),faxPdf(sip,[header,page]))
})

test('MH and MR T.4 lines preserve white and black pixels, fill and end of document',()=>{
  const mh=decodeT4(image)
  assert.equal(mh.width,1728)
  assert.deepEqual(mh.pixels,Buffer.concat([Buffer.alloc(216),Buffer.alloc(216,255)]))
  const mr=decodeT4(bits(eol+'1'+blank+'000'+eol+'01'+(eol+'1').repeat(6)))
  assert.deepEqual(mr.pixels,Buffer.alloc(432))
  assert.throws(()=>decodeT4(image.subarray(0,-4)),Invalid)
})

test('T.38 PDF includes two pages from v0 and v1 fields, ignoring training and duplicate UDPTL',()=>{
  const a=packet(2,0xe0,image.subarray(0,4))
  const pdf=faxPdf(sip,[header,packet(1,0xf0,Buffer.alloc(3)),a,a,packet(3,0xf0,image.subarray(4)),packet(4,0xb0,image),packet(5,0x38)])
  const text=pdf.toString('latin1')
  assert.ok(text.startsWith('%PDF-1.4') && text.endsWith('%%EOF\n'))
  assert.match(text,/\/Count 2/)
  const xref=Number(/startxref\n(\d+)/.exec(text)![1])
  assert.equal(text.slice(xref,xref+4),'xref')
  for(const [i,row] of text.slice(xref).split('\n').slice(3,11).entries()) assert.ok(text.slice(Number(row.slice(0,10))).startsWith(i+1+' 0 obj'))
  const start=text.indexOf('stream\n')+7
  assert.deepEqual(inflateSync(pdf.subarray(start,text.indexOf('\nendstream',start))),decodeT4(image).pixels)
})
test('missing negotiation, missing data, lost packets and ECM never return a partial PDF',()=>{
  assert.throws(()=>faxPdf([header],[header]),Missing)
  assert.throws(()=>faxPdf(sip,[header]),Missing)
  assert.throws(()=>faxPdf(sip,[header,packet(1,0xe0,image),packet(3,0x70)]),Invalid)
  assert.throws(()=>faxPdf(sip,[header,packet(1,0xf0,image),packet(2,0x80,image)]),Unsupported)
})

test('T.38 secondary IFPs repair a gap across sequence wrap without duplicating late data',()=>{
  const chunk=(start:number,end:number)=>Buffer.concat([Buffer.from([5+end-start,0xd0,1,0xe0,0,end-start-1]),image.subarray(start,end)])
  const first=frame(1,datagram(Buffer.concat([Buffer.from([255,254]),chunk(0,3),Buffer.from([0,0])])))
  const last=Buffer.concat([Buffer.from([0,1,3,0xd0,1,0x70,0,2]),chunk(7,image.length),chunk(3,7)])
  const expected=faxPdf(sip,[header,packet(1,0xf0,image)])
  assert.deepEqual(faxPdf(sip,[header,first,frame(2,datagram(last)),packet(0,0xe0,image)]),expected)
  assert.throws(()=>faxPdf(sip,[header,first,frame(2,datagram(last.subarray(0,-1)))]),Invalid)
  last[6]=128
  assert.throws(()=>faxPdf(sip,[header,first,frame(2,datagram(last))]),Invalid)
})

test('T.38 reconstructs reordered page fragments, including the first packet and sequence wrap',()=>{
  const a=packet(65534,0xe0,image.subarray(0,4))
  const b=packet(65535,0xe0,image.subarray(4,8))
  const c=packet(0,0xe0,image.subarray(8))
  const end=packet(1,0x70)
  const expected=faxPdf(sip,[header,packet(1,0xf0,image)])
  for(const order of [[a,c,end,b],[end,c,b,a],[b,a,end,a,c],[a,end,b,c,b]])
    assert.deepEqual(faxPdf(sip,[header,...order]),expected)
  assert.throws(()=>faxPdf(sip,[header,a,end,c]),Invalid)
})

test('T.38 keeps reordered packets separate per direction and preserves page order',()=>{
  const other=bits(eol+ink+eol.repeat(6))
  const reverse=(buf:Buffer)=>{
    const copy=Buffer.from(buf)
    copy.writeUInt16BE(4001,16+34)
    copy.writeUInt16BE(6001,16+36)
    return copy
  }
  const a=packet(1,0xe0,image.subarray(0,3)),b=packet(2,0xf0,image.subarray(3))
  const c=reverse(packet(1,0xe0,other.subarray(0,3))),d=reverse(packet(2,0xf0,other.subarray(3)))
  const expected=faxPdf(sip,[header,packet(1,0xf0,other),packet(2,0xf0,image)])
  assert.deepEqual(faxPdf(sip,[header,a,d,b,c]),expected)
  assert.throws(()=>faxPdf(sip,[header,a,d,c]),Invalid)
})

test('T.38 bounds reordering and rejects an unrepaired gap even after a complete page',()=>{
  const first=packet(1,0xf0,image)
  const start=packet(2,0xe0,image.subarray(0,3))
  const middle=packet(3,0xe0,image.subarray(3))
  const padding=Array.from({length:127},(_,i)=>packet(4+i,0x60))
  const end=packet(131,0x70)
  const expected=faxPdf(sip,[header,first,packet(2,0xf0,image)])
  assert.deepEqual(faxPdf(sip,[header,first,start,...padding,middle,end]),expected)
  assert.throws(()=>faxPdf(sip,[header,first,start,...padding,end,middle]),Invalid)
})

test('a late UDPTL packet can supply a backup for a different lost fragment',()=>{
  const a=packet(10,0xe0,image.subarray(0,3))
  const end=packet(13,0x70)
  const chunk=(start:number,stop:number)=>Buffer.concat([Buffer.from([5+stop-start,0xd0,1,0xe0,0,stop-start-1]),image.subarray(start,stop)])
  const c=Buffer.concat([Buffer.from([0,12]),chunk(7,image.length),Buffer.from([0,1]),chunk(3,7)])
  const expected=faxPdf(sip,[header,packet(1,0xf0,image)])
  assert.deepEqual(faxPdf(sip,[header,a,end,frame(3,datagram(c))]),expected)
  const truncated=frame(3,datagram(c.subarray(0,-1)))
  assert.throws(()=>faxPdf(sip,[header,a,end,truncated]),Invalid)
  assert.deepEqual(faxPdf(sip,[header,a,end,truncated,packet(11,0xe0,image.subarray(3,7))]),expected)
})

test('T.38 recognises a framed training check followed by a page with carrier fill',()=>{
  const training=Buffer.concat([Buffer.of(0xff),Buffer.alloc(2700),Buffer.alloc(84,0xff)])
  const frames=[header]
  let seq=1
  for(let i=0;i<training.length;i+=72)
    frames.push(packet(seq++,i+72>=training.length?0xf0:0xe0,training.subarray(i,i+72)))
  assert.throws(()=>faxPdf(sip,frames),Missing)
  const page=Buffer.concat([Buffer.of(0x7f),Buffer.alloc(256,0xff),image])
  for(let i=0;i<page.length;i+=72)
    frames.push(packet(seq++,i+72>=page.length?0xf0:0xe0,page.subarray(i,i+72)))
  assert.deepEqual(faxPdf(sip,frames),faxPdf(sip,[header,packet(1,0xf0,image)]))
  assert.throws(()=>faxPdf(sip,[header,packet(1,0xf0,Buffer.from([255,0,0,255]))]),Unsupported)
})

test('T.4 accepts noisy fill after a complete MR row without dropping pixels or bypassing RTC',()=>{
  const prefix=eol+'1'+blank+eol+'01'
  const suffix=(eol+'1').repeat(6)
  const expected=decodeT4(bits(prefix+suffix))
  const noise='00111010'.repeat(14)
  assert.deepEqual(decodeT4(bits(prefix+noise+suffix)),expected)
  assert.throws(()=>decodeT4(bits(prefix+noise+suffix.slice(0,-13))),Invalid)
  assert.throws(()=>decodeT4(bits(prefix+'1'.repeat(129)+suffix)),Invalid)
  assert.throws(()=>decodeT4(bits(prefix+noise)),Invalid)
})

test('T.38 secondary IFP restores the first fragment of a page as well as a later one',()=>{
  const chunk=(start:number,end:number)=>Buffer.concat([Buffer.from([5+end-start,0xd0,1,0xe0,0,end-start-1]),image.subarray(start,end)])
  const whole=(seq:number,n:number)=>{
    const payload=Buffer.concat([Buffer.from([0,image.length-1]),image])
    return frame(n,datagram(Buffer.concat([Buffer.from([seq>>8,seq&255,3+payload.length,0xd0,1,0xf0]),payload,Buffer.from([0,0])])))
  }
  // Sequence 65534 carried the first three bytes of the second page and was lost.
  const second=frame(2,datagram(Buffer.concat([Buffer.from([255,255]),chunk(3,7),Buffer.from([0,1]),chunk(0,3)])))
  const third=frame(3,datagram(Buffer.concat([Buffer.from([0,0]),chunk(7,image.length),Buffer.from([0,0])])))
  const end=frame(4,datagram(Buffer.from([0,1,3,0xd0,1,0x70,0,0])))
  const expected=faxPdf(sip,[header,whole(1,1),whole(2,2)])
  assert.deepEqual(faxPdf(sip,[header,whole(65533,1),second,third,end]),expected)
})
