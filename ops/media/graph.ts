import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { readWav } from './wav.ts'
import { type reader, Unsupported } from './capture.ts'

type GraphType = 'S' | 'P' | 'ALL'
type Side = 'L' | 'R'
const spectrumHeight = 32
const waveHeight = 128
const windowSize = spectrumHeight * 2
const maxColumns = 16384

// Sniffer tools.cpp: 20/40/80/160 ms per pixel. Keep long calls within
// the image limit by widening the interval, never by dropping the tail.
function columnSize(rate:number, frames:number) {
  const seconds = frames / rate
  const ms = seconds > 1800 ? 160 : seconds > 600 ? 80 : seconds > 300 ? 40 : 20
  return Math.max(Math.floor(rate*ms/1000), Math.ceil(frames/maxColumns))
}

// Precompute the 32 positive-frequency DFT kernels with the sniffer's Hann
// window. Only one short window at the start of each time column is needed.
function kernels() {
  const real = new Float64Array(spectrumHeight*windowSize)
  const imag = new Float64Array(real.length)
  for (let bin=0; bin<spectrumHeight; bin++) {
    for (let i=0; i<windowSize; i++) {
      const weight = (1-Math.cos(2*Math.PI*i/(windowSize-1)))/2
      const phase = 2*Math.PI*i*bin/windowSize
      real[bin*windowSize+i] = weight*Math.cos(phase)
      imag[bin*windowSize+i] = -weight*Math.sin(phase)
    }
  }
  return {real,imag}
}

function powerColour(level:number) {
  const clip = (n:number)=>Math.min(255,Math.max(0,n))
  const red = clip((level-160)*8)
  const green = clip(Math.min((level-64)*4,255-(level-192)*8))
  const blue = clip(Math.min(level*4,255-(level-128)*8))
  return [red,green,blue,255]
}

function raster(input:ReturnType<typeof reader>, frames:number, rate:number, channels:number, type:GraphType, side:Side) {
  if (side==='R' && channels!==2) throw new Unsupported('No right channel')
  const stride = channels*2, offset = side==='L'?0:2
  const step = columnSize(rate,frames)
  const width = Math.ceil(frames/step)
  const wave = type!=='S', spectrum = type!=='P'
  const height = (wave?waveHeight:0)+(spectrum?spectrumHeight:0)
  // Use the same native renderer as Dashboard exports, inside the existing
  // short-lived media process. No raw samples cross the graph output pipe.
  const {createCanvas}:typeof import('@napi-rs/canvas') = createRequire(resolve('server/index.mjs'))('@napi-rs/canvas')
  const canvas = createCanvas(width,height)
  const ctx = canvas.getContext('2d')
  const pixels = ctx.createImageData(width,height)
  const basis = spectrum ? kernels() : undefined
  const palette = Array.from({length:256},(_,i)=>powerColour(i))
  const samples = new Int16Array(windowSize)
  const ink = side==='L'?[39,101,189,255]:[12,132,111,255]
  pixels.data.fill(255)
  for (let x=0; x<width; x++) {
    const count = Math.min(step,frames-x*step)
    const pcm = input.take(count*stride)!
    if (wave) {
      let peak=0
      for (let i=0; i<count; i++) peak=Math.max(peak,Math.abs(pcm.readInt16LE(i*stride+offset)))
      const radius = Math.max(1,Math.round(peak*waveHeight/65536))
      const middle = (spectrum?spectrumHeight:0)+waveHeight/2
      for (let y=middle-radius; y<middle+radius; y++) pixels.data.set(ink,(y*width+x)*4)
    }
    if (basis) {
      for (let i=0;i<windowSize;i++) samples[i] = i<count ? pcm.readInt16LE(i*stride+offset) : 0
      for (let bin=0;bin<spectrumHeight;bin++) {
        let re=0, im=0
        for (let i=0;i<windowSize;i++) {
          const index=bin*windowSize+i
          re+=samples[i]!*basis.real[index]!
          im+=samples[i]!*basis.imag[index]!
        }
        const level=Math.min(255,Math.floor(Math.log(Math.max(1,Math.hypot(re,im)))*256/13.86))
        pixels.data.set(palette[level]!,((spectrumHeight-1-bin)*width+x)*4)
      }
    }
  }
  ctx.putImageData(pixels,0,0)
  return canvas.toBuffer('image/png')
}

export function audioGraph(source:Iterable<Buffer>,type:GraphType,side:Side) {
  return readWav(source,(input,frames,rate,channels)=>raster(input,frames,rate,channels,type,side))
}
