import test from 'node:test'
import assert from 'node:assert/strict'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { audioGraph } from '../ops/media/graph.ts'
import { Invalid, TooLarge, Unsupported } from '../ops/media/capture.ts'
import { pcm } from './media-fixtures.ts'

async function decode(png:Buffer) {
  const img = await loadImage(png)
  const ctx = createCanvas(img.width,img.height).getContext('2d')
  ctx.drawImage(img,0,0)
  return {width:img.width,height:img.height,pixels:ctx.getImageData(0,0,img.width,img.height).data}
}

test('getAudioGraph separates stereo PCM, tracks frequency bins and stacks S above P',async()=>{
  // At 8 kHz, 500 Hz and 1500 Hz occupy bins 4 and 12 in a 64-sample transform.
  const source = pcm(1,2,(time,side)=>time>=0.5?0:Math.round((side?22000:6000)*Math.sin(2*Math.PI*time*(side?1500:500))))
  const chunks=[source.subarray(0,7),source.subarray(7,193),source.subarray(193)]
  for (const side of ['L','R'] as const) {
    const spectrum = await decode(audioGraph(chunks,'S',side))
    const peaks = await decode(audioGraph(chunks,'P',side))
    const both = await decode(audioGraph(chunks,'ALL',side))
    assert.equal(both.width,50)
    assert.equal(spectrum.height,32)
    assert.equal(peaks.height,128)
    assert.equal(both.height,160)
    assert.deepEqual(both.pixels.subarray(0,spectrum.pixels.length),spectrum.pixels)
    assert.deepEqual(both.pixels.subarray(spectrum.pixels.length),peaks.pixels)
    const red=(bin:number,x=3)=>spectrum.pixels[((31-bin)*50+x)*4]!
    assert.ok(side==='L'?red(4)>red(12):red(12)>red(4))
    assert.equal(red(4,40),0)
    assert.equal(red(12,40),0)
    const ink=(x:number,y:number)=>peaks.pixels[(y*50+x)*4]!==255
    assert.equal(ink(3,40),side==='R')
    assert.ok(ink(3,59)&&!ink(40,59))
  }
})

test('getAudioGraph rejects absent channels, bad PCM and truncation without returning partial images',()=>{
  const mono=pcm(1,1)
  assert.throws(()=>audioGraph([mono],'S','R'),Unsupported)
  assert.ok(audioGraph([mono],'ALL','L').length>0)
  for(const sample of [mono.subarray(0,-1),mono.subarray(0,40),Buffer.concat([mono,Buffer.of(1)]),pcm(0)])
    assert.throws(()=>audioGraph([sample],'ALL','L'),Invalid)
  const other=pcm(1)
  other.writeUInt16LE(3,32)
  assert.throws(()=>audioGraph([other],'P','L'),Unsupported)
  const long=pcm(1)
  const length=8000*4*(4*3600+1)
  long.writeUInt32LE(length+48,4)
  long.writeUInt32LE(length,52)
  assert.throws(()=>audioGraph([long],'S','L'),TooLarge)
})

test('getAudioGraph widens columns for long calls and keeps a final partial time slot',()=>{
  const wav=pcm(301,1)
  wav.writeInt16LE(-32768,wav.length-2)
  const png=audioGraph([wav],'P','L')
  assert.equal(png.readUInt32BE(16),7525)
  const short=pcm(0.021,1)
  assert.equal(audioGraph([short],'S','L').readUInt32BE(16),2)
})
