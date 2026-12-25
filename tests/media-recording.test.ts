import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { convert } from '../ops/media/audio.ts'
import { Invalid, Missing } from '../ops/media/capture.ts'
import { encodeOgg } from '../ops/media/ogg.ts'
import { datagram, frame, header, pcm, words } from './media-fixtures.ts'

function checkOgg(bytes:Buffer,channels:number,frames:number) {
  assert.equal(bytes.toString('ascii',28,35),'\x01vorbis')
  assert.equal(bytes[39],channels)
  assert.equal(bytes.readUInt32LE(40),8000)
  let pos=0, seq=0, last=0n, end=false
  while (pos<bytes.length) {
    assert.ok(!end)
    assert.equal(bytes.toString('ascii',pos,pos+4),'OggS')
    assert.equal(bytes.readUInt32LE(pos+18),seq++)
    last=bytes.readBigUInt64LE(pos+6)
    end=!!(bytes[pos+5]! & 4)
    const segments=bytes[pos+26]!
    pos+=27
    pos+=segments+bytes.subarray(pos,pos+segments).reduce((a,b)=>a+b,0)
  }
  assert.equal(pos,bytes.length)
  assert.ok(end && seq>=3)
  assert.equal(last,BigInt(frames))
}

test('Ogg Vorbis encodes split mono and stereo WAV including the final partial block',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'media-test-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  for (const channels of [1,2]) {
    const wav=pcm(3,channels,(time,side)=>Math.round(25000*Math.sin(time*(side+1)*3600)))
    const path=join(folder,channels+'.ogg')
    await encodeOgg([wav.subarray(0,51),wav.subarray(51,5001),wav.subarray(5001)],path)
    checkOgg(readFileSync(path),channels,24000)
  }
  await assert.rejects(encodeOgg([pcm(1).subarray(0,-2)],join(folder,'short.ogg')),Invalid)
  await assert.rejects(encodeOgg([pcm(1),Buffer.from('bad')],join(folder,'extra.ogg')),Invalid)
})

test('after connect removes early RTP using the first matching INVITE answer at microsecond precision',t=>{
  const folder=mkdtempSync(join(tmpdir(),'media-test-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  const sip=(us:number,status:number,fields:string)=>
    frame(us,datagram(Buffer.from('SIP/2.0 '+status+' Test\r\n'+fields+'\r\n\r\nm=audio 20 RTP/AVP 8\r\n')))
  const ok='Call-ID: leg\r\nCSeq: 33 INVITE'
  const unrelated=[header,sip(0,183,ok),sip(1,200,ok.replace('leg','Leg')),sip(2,200,ok.replace('INVITE','OPTIONS')),
    sip(3,200,ok+'\r\ni: another'),sip(4,200,'Content-Type: text/plain\r\n\r\n'+ok)]
  const rtp=(us:number,value:number)=>frame(us,datagram(Buffer.concat([words(0x80080001,us,17),Buffer.from([value])])))
  const audio=(data:Buffer[])=>Buffer.concat([...convert(folder,'0.0.0.2',data,
    [header,rtp(99,0xaa),rtp(100,0xd5),rtp(97,0xaa)],undefined,undefined,'leg')])
  assert.throws(()=>audio(unrelated),Missing)
  const result=audio([...unrelated,sip(120,200,ok),sip(100,200,'i: leg\r\nCSeq: 33 INVITE')])
  assert.equal(result.length,52)
  assert.equal(result.readInt16LE(44),8)
  assert.equal(result.readInt16LE(48),8)
})
