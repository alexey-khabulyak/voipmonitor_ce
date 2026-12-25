import { Invalid, reader, TooLarge, Unsupported } from './capture.ts'

export function readWav<T>(source:Iterable<Buffer>,
  consume:(input:ReturnType<typeof reader>,frames:number,rate:number,channels:1|2)=>T) {
  const input = reader(source)
  try {
    const head = input.take(12)!
    if (head.toString('latin1',0,4)!=='RIFF' || head.toString('latin1',8)!=='WAVE') throw new Invalid()
    let remaining = head.readUInt32LE(4)-4
    let channels=0, rate=0, metadata=0
    let result:T | undefined
    for (let n=0;remaining>=8 && n<256;n++) {
      const chunk = input.take(8)!
      const name = chunk.toString('latin1',0,4), size = chunk.readUInt32LE(4)
      remaining -= 8+size+(size&1)
      if (remaining<0) throw new Invalid()
      if (name==='data') {
        if (result!==undefined || (channels!==1 && channels!==2) || !size || size%(channels*2)) throw new Invalid()
        const frames = size/(channels*2)
        if (frames>rate*4*3600) throw new TooLarge()
        result = consume(input,frames,rate,channels)
      } else {
        metadata += size
        if (metadata>1024*1024) throw new TooLarge()
        const chunkData = input.take(size)!
        if (name==='fmt ') {
          if (channels || size<16) throw new Invalid()
          channels=chunkData.readUInt16LE(2)
          rate=chunkData.readUInt32LE(4)
          if (chunkData.readUInt16LE(0)!==1 || chunkData.readUInt16LE(14)!==16 ||
            (channels!==1 && channels!==2) || rate<1000 || rate>192000) throw new Unsupported()
          if (chunkData.readUInt16LE(12)!==channels*2 || chunkData.readUInt32LE(8)!==rate*channels*2) throw new Invalid()
        }
      }
      if (size&1) input.take(1)
    }
    if (result===undefined || remaining!==0 || input.take(1,true)) throw new Invalid()
    return result
  } finally { input.close() }
}
