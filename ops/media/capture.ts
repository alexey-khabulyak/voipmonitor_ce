import { gunzipSync, zstdDecompressSync, constants as zlib } from 'node:zlib'
import { validCallDate } from '../../shared/callDate.ts'
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'

export const maxBlock = 1024 * 1024
export class Invalid extends Error {}
export class Unsupported extends Error {}
export class Missing extends Error {}
export class TooLarge extends Error {}

export function mediaPath(folder: string, date: string, kind: 'SIP' | 'RTP' | 'AUDIO') {
  if (!validCallDate(date) || !['SIP','RTP','AUDIO'].includes(kind)) throw new Invalid()
  return join(folder, date.slice(0,10), date.slice(11,13), date.slice(14,16), kind, kind === 'AUDIO' ? 'media.wav' : 'media.pcap')
}

// Only fixed filenames under the server's private per-request directory are read.
export function* fileChunks(path: string) {
  if (realpathSync(path) !== path) throw new Invalid()
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!fstatSync(fd).isFile()) throw new Invalid()
    while (true) {
      const buf = Buffer.allocUnsafe(65536)
      const n = readSync(fd,buf)
      if (!n) return
      yield buf.subarray(0,n)
    }
  } finally { closeSync(fd) }
}

// Packet headers and bodies can straddle any number of file or LZO blocks.
function* pieces(source: Iterable<Buffer>) {
  for (const chunk of source) if (chunk.length) yield chunk
}

export function reader(source: Iterable<Buffer>) {
  const iterator = pieces(source)
  let rest: Buffer = Buffer.alloc(0)
  return {
    take(length: number, optional = false): Buffer | undefined {
      let result: Buffer | undefined
      let written = 0
      while (written < length) {
        if (!rest.length) {
          const next = iterator.next()
          if (next.done) {
            if (optional && !written) return
            throw new Invalid('Truncated input')
          }
          rest = next.value
        }
        const part = rest.subarray(0, length-written)
        rest = rest.subarray(part.length)
        if (part.length === length) return part
        result ??= Buffer.allocUnsafe(length)
        part.copy(result,written)
        written += part.length
      }
      return result ?? Buffer.alloc(0)
    },
    *remaining() {
      if (rest.length) yield rest
      yield* iterator
    },
    close() { iterator.return() },
  }
}

const require = createRequire(import.meta.url)

function lzoDecoder(): (data: Buffer, raw: number) => Buffer {
  const koffi: typeof import('koffi') = require('koffi')
  const lib = koffi.load('liblzo2.so.2')
  const unpack = lib.func('int lzo1x_decompress_safe(const void *src, size_t len, void *out, _Inout_ size_t *size, void *work)')
  return (input: Buffer, raw: number) => {
    const out = Buffer.alloc(raw)
    const size = [raw]
    if (unpack(input,input.length,out,size,null) !== 0 || size[0] !== raw) throw new Invalid('Corrupt LZO block')
    return out
  }
}

export function* blocks(source: Iterable<Buffer>, decoder = lzoDecoder) {
  const input = reader(source)
  try {
    const magic = input.take(3)!
    const gzip=magic.equals(Buffer.from([0x1f,0x8b,8]))
    if (gzip || magic.equals(Buffer.from([0x28,0xb5,0x2f]))) {
      const parts=[magic]
      const maxOutputLength=32*maxBlock
      let length=magic.length
      for(const part of input.remaining()) {
        length+=part.length
        if(length>maxOutputLength || parts.length>65536) throw new TooLarge()
        parts.push(part)
      }
      const bytes=Buffer.concat(parts,length)
      let plain:Buffer
      try {
        plain=gzip ? gunzipSync(bytes,{maxOutputLength}) :
          zstdDecompressSync(bytes,{maxOutputLength,params:{[zlib.ZSTD_d_windowLogMax]:25}})
      } catch(error) {
        if((error as NodeJS.ErrnoException).code==='ERR_BUFFER_TOO_LARGE') throw new TooLarge()
        throw new Invalid('Corrupt compressed PCAP')
      }
      yield plain
      return
    }
    if (magic.toString('latin1') !== 'LZO') {
      yield magic
      yield* input.remaining()
      return
    }
    let unpack: ReturnType<typeof decoder> | undefined
    while (true) {
      const lengths = input.take(8,true)
      if (!lengths) return
      const raw = lengths.readUInt32LE(), packed = lengths.readUInt32LE(4)
      if (!raw || !packed || raw > maxBlock || packed > maxBlock) throw new Invalid('Invalid LZO lengths')
      const data = input.take(packed)!
      unpack ??= decoder()
      yield unpack(data,raw)
    }
  } finally { input.close() }
}

export interface Packet { time: number, record: Buffer }
export function capture(source: Iterable<Buffer>) {
  const input = reader(source)
  try {
    const header = Buffer.from(input.take(24)!)
    const nano=header.readUInt32LE()===0xa1b23c4d
    const link=header.readUInt32LE(20)
    if ((!nano && header.readUInt32LE()!==0xa1b2c3d4) || header.readUInt32LE(4)!==0x40002 ||
        ![1,113,276].includes(link)) throw new Unsupported('Unsupported PCAP format')
    // All downstream consumers expect microseconds and an Ethernet header.
    const cooked=link===113?16:link===276?20:0
    header.writeUInt32LE(0xa1b2c3d4)
    header.writeUInt32LE(1,20)
    function* packets(): Generator<Packet> {
      try {
        while (true) {
          const prefix = input.take(16,true)
          if (!prefix) return
          const length=prefix.readUInt32LE(8), wire=prefix.readUInt32LE(12)
          const us=Math.floor(prefix.readUInt32LE(4)/(nano?1000:1))
          if(length>maxBlock || length>wire || length<cooked || us>=1000000) throw new Invalid('Invalid packet')
          const bytes=input.take(length)!
          const metadata=Buffer.from(prefix)
          metadata.writeUInt32LE(us,4)
          let payload=bytes
          if(cooked) {
            const ethernet=Buffer.alloc(14)
            ethernet.writeUInt16BE(bytes.readUInt16BE(link===113?14:0),12)
            payload=Buffer.concat([ethernet,bytes.subarray(cooked)])
            metadata.writeUInt32LE(payload.length,8)
            metadata.writeUInt32LE(wire-cooked+14,12)
          }
          yield { time: prefix.readUInt32LE()*1000000+us,record:Buffer.concat([metadata,payload]) }
        }
      } finally { input.close() }
    }
    return { header, packets: packets(), close: input.close }
  } catch (e) { input.close(); throw e }
}

export interface Source { data: Iterable<Buffer>, sip: boolean }

// Keep only the next record of each capture. SIP wins ties in input order.
export function* merge(sources: Source[], transform?: (packet: Buffer, sip: boolean) => Buffer) {
  const streams: ReturnType<typeof capture>[] = []
  try {
    for (const source of sources) streams.push(capture(source.data))
    const heads = streams.map(s => s.packets.next())
    let count = 0, bytes = 24
    while (true) {
      let index = -1, earliest = Infinity
      for (const [i,head] of heads.entries()) {
        if (!head.done && head.value.time < earliest) { earliest = head.value.time; index = i }
      }
      if (index < 0) {
        if (!count) throw new Missing('No packets')
        return
      }
      const record = heads[index]!.value!.record
      const output = transform ? transform(record,sources[index]!.sip) : record
      if (!count) {
        const header = streams.map(s => s.header).reduce((a,b) => a.readUInt32LE(16) >= b.readUInt32LE(16) ? a : b)
        if (transform) {
          const clean = Buffer.alloc(24)
          header.copy(clean,0,0,8)
          clean.writeUInt32LE(65535+22,16)
          clean.writeUInt32LE(1,20)
          yield clean
        } else yield header
      }
      count++
      bytes += output.length
      if (transform && (count > 600000 || bytes > 128*1024*1024)) throw new TooLarge()
      yield output
      heads[index] = streams[index]!.packets.next()
    }
  } finally { for (const stream of streams) stream.close() }
}
