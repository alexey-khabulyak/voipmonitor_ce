import { closeSync, openSync, writeSync } from 'node:fs'
import { Invalid, TooLarge, Unsupported } from './capture.ts'
import { readWav } from './wav.ts'

// Encode to a private file. The worker opens it for streaming only after the
// complete RIFF (including chunks after data) and encoder finalization succeed.
export async function encodeOgg(source:Iterable<Buffer>,path:string) {
  const {createOggEncoder} = await import('wasm-media-encoders/esnext')
  const encoder = await createOggEncoder()
  const fd = openSync(path,'wx',0o600)
  let bytes = 0
  function write(block:Uint8Array) {
    if (!block.length) return
    bytes += block.length
    if (bytes>256*1024*1024) throw new TooLarge()
    if (writeSync(fd,block)!==block.length) throw new Invalid()
  }
  try {
    readWav(source,(input,frames,rate,channels)=>{
      try { encoder.configure({sampleRate:rate,channels}) }
      catch { throw new Unsupported('Unsupported Vorbis format') }
      const planes = Array.from({length:channels},()=>new Float32Array(4096))
      for (let offset=0;offset<frames;offset+=4096) {
        const count = Math.min(4096,frames-offset)
        const pcm = input.take(count*channels*2)!
        for (let side=0;side<channels;side++) {
          const samples=planes[side]!
          for (let i=0;i<count;i++) samples[i]=pcm.readInt16LE((i*channels+side)*2)/32768
        }
        // The returned view is valid only until the next call into WASM.
        write(encoder.encode(count===4096 ? planes : planes.map(p=>p.subarray(0,count))))
      }
      write(encoder.finalize())
      if (!bytes) throw new Invalid()
      return bytes
    })
  } finally { closeSync(fd) }
}
