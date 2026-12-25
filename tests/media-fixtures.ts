export const header = Buffer.from('d4c3b2a10200040000000000000000001027000001000000','hex')
export function frame(us: number, data: Buffer, original = data.length, sec = 10) {
  const prefix = Buffer.alloc(16)
  prefix.writeUInt32LE(sec)
  prefix.writeUInt32LE(us,4)
  prefix.writeUInt32LE(data.length,8)
  prefix.writeUInt32LE(original,12)
  return Buffer.concat([prefix,data])
}
export function datagram(payload: Buffer) {
  const ip = Buffer.from('0000000000000000000000000800450000000001000040110000000000010000000217710fa100000000','hex')
  ip.writeUInt16BE(payload.length+28,16)
  ip.writeUInt16BE(payload.length+8,38)
  return Buffer.concat([ip,payload])
}
export function control(pt: number, count: number, data: Buffer) {
  const prefix = Buffer.from([128|count,pt,0,0])
  prefix.writeUInt16BE(data.length/4,2)
  return Buffer.concat([prefix,data])
}
export function words(...values: number[]) {
  const data = Buffer.alloc(values.length*4)
  values.forEach((value,i) => data.writeUInt32BE(value >>> 0,4*i))
  return data
}
export function pcm(seconds: number, channels = 2, sample?: (time: number, side: number) => number) {
  const frames = seconds * 8000
  const wav = Buffer.alloc(56 + frames * channels * 2)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEJUNK', 8)
  wav.writeUInt32LE(3, 16)
  wav.write('fmt ', 24)
  wav.writeUInt32LE(16, 28)
  wav.writeUInt16LE(1, 32)
  wav.writeUInt16LE(channels, 34)
  wav.writeUInt32LE(8000, 36)
  wav.writeUInt32LE(8000 * channels * 2, 40)
  wav.writeUInt16LE(channels * 2, 44)
  wav.writeUInt16LE(16, 46)
  wav.write('data', 48)
  wav.writeUInt32LE(wav.length - 56, 52)
  if (sample) for (let frame = 0; frame < frames; frame++) {
    for (let c = 0; c < channels; c++)
      wav.writeInt16LE(sample(frame / 8000, c), 56 + (frame * channels + c) * 2)
  }
  return wav
}

export const endpoints = { source:'0.0.0.1', destination:'0.0.0.2', sport:6001, dport:4001 }
