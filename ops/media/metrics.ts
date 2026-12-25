import type { RtcpReport, RtcpCapture } from '../../shared/rtcp.ts'
import type { RtpSample, QualityStream } from '../../shared/quality.ts'
import { capture, Invalid } from './capture.ts'

type Endpoints = Pick<RtcpReport,'source' | 'destination' | 'sport' | 'dport'>
type Report = Omit<RtcpReport, keyof Endpoints | 'time'>
export type Identity = Endpoints & { ssrc: number }
export type Stream = Omit<QualityStream,'samples' | 'direction'> & { direction: number | null, clock: number | null }

export function streamKey(s: Identity) {
  return [s.source,s.sport,s.destination,s.dport,s.ssrc].join('/')
}

// Parse the entire compound packet before passing any report to the caller.
export function controlBlocks(data: Buffer) {
  const parts: { kind: number, count: number, content: Buffer }[] = []
  const reports: Report[] = []
  for (let offset = 0; offset < data.length;) {
    if (offset+4 > data.length) throw new Invalid()
    const flags = data[offset]!, kind = data[offset+1]!, count = flags & 31
    const end = offset + 4*(1+data.readUInt16BE(offset+2))
    if (flags >> 6 !== 2 || kind < 192 || kind > 223 || end > data.length) throw new Invalid()
    const pad = flags & 32 ? data[end-1]! : 0
    if ((flags & 32) && (end !== data.length || !pad || pad%4 || pad > end-offset-4)) throw new Invalid()
    const content = data.subarray(offset+4,end-pad)
    parts.push({ kind,count,content })
    offset = end
    if (kind !== 200 && kind !== 201) continue
    const start = kind === 200 ? 24 : 4
    if (start + count*24 > content.length) throw new Invalid()
    const base: Omit<Report,'block'> = { type: kind === 200 ? 'SR' : 'RR',
      sender: content.readUInt32BE(), sent: kind === 200 ? content.readUInt32BE(16) : null }
    if (!count) reports.push({ ...base, block: null })
    for (let pos = start; pos < start+count*24; pos += 24) {
      reports.push({ ...base, block: {
        ssrc: content.readUInt32BE(pos), fraction: content[pos+4]!, lost: content.readIntBE(pos+5,3),
        sequence: content.readUInt32BE(pos+8), jitter: content.readUInt32BE(pos+12),
        delay: content.readUInt32BE(pos+16) ? content.readUInt32BE(pos+20) : null,
      } })
    }
  }
  return { parts,reports }
}

// A snaplen cut is a complete PCAP record with fewer bytes than on the wire.
// Expose only the fixed RTP fields. Never treat a partial RTCP report as RTP.
export function truncatedRtp(frame: Buffer, wireLength: number, udp: number, ipEnd: number) {
  const start = udp+8
  const pt = frame[start+1]!
  if (wireLength < ipEnd || frame.length >= ipEnd || frame.length < start+12 ||
      udp+frame.readUInt16BE(udp+4) !== ipEnd || frame[start]! >> 6 !== 2 ||
      (pt >= 192 && pt <= 223)) throw new Invalid()
  const header = Buffer.from(frame.subarray(start,start+12))
  header[0] = 128 // no padding, extension or CSRC list in the shortened datagram
  return header
}

export function mediaUdp(frame: Buffer, wireLength?: number) {
  let ip = 14
  while (ip <= frame.length && [0x8100,0x88a8].includes(frame.readUInt16BE(ip-2))) ip += 4
  if (frame.length < ip+20 || frame.readUInt16BE(ip-2) !== 0x800 ||
      frame[ip]! >> 4 !== 4 || frame[ip+9] !== 17) return
  const udp = ip + (frame[ip]! & 15)*4
  if (udp < ip+20 || frame.length < udp+10 || frame.readUInt16BE(ip+6) & 0x3fff) throw new Invalid()
  if (frame[udp+8]! >> 6 !== 2) return
  const size = frame.readUInt16BE(udp+4)
  const ipEnd = ip+frame.readUInt16BE(ip+2)
  if (size < 12 || udp+size > ipEnd) throw new Invalid()
  const data = udp+size > frame.length
    ? truncatedRtp(frame,wireLength ?? frame.length,udp,ipEnd)
    : frame.subarray(udp+8,udp+size)
  return {
    endpoints: { source: frame.subarray(ip+12,ip+16).join('.'), destination: frame.subarray(ip+16,ip+20).join('.'),
      sport: frame.readUInt16BE(udp), dport: frame.readUInt16BE(udp+2) },
    data,
  }
}

export class RtpQuality {
  readonly bins = new Map<number,RtpSample>()
  private clock: number | null
  private pending = new Map<number,RtpSample>()
  private highest?: number
  private restart?: number
  private last?: { time: number, timestamp: number, payload: number }
  private jitter = 0

  constructor(clock: number | null) { this.clock = clock }

  add(time: number, sequence: number, timestamp: number, payload: number) {
    const second = Math.floor(time/1000000)
    const bin = this.bins.get(second) ?? { second,received:0,lost:0,jitter:null,variation:null,resets:0 }
    this.bins.set(second,bin)
    const gap = this.highest === undefined ? 1 : (sequence-this.highest) & 65535
    if (!gap) return
    if (gap >= 65536-100) {
      // Correct the original bin once when a previously missing packet arrives.
      const missing = this.pending.get(sequence)
      if (missing) { missing.lost--; missing.received++; this.pending.delete(sequence) }
      return
    }
    if (gap >= 3000) {
      if (this.restart !== sequence) { this.restart = (sequence+1) & 65535; return }
      this.last = undefined
      bin.resets++
      this.pending.clear()
    } else if (gap > 1) {
      bin.lost += gap-1
      for (let n = 1; n < Math.min(gap,101); n++) this.pending.set((sequence-n) & 65535,bin)
    }
    this.restart = undefined
    for (const n of this.pending.keys()) if (((sequence-n) & 65535) > 100) this.pending.delete(n)
    this.highest = sequence
    bin.received++
    const last = this.last
    if (this.clock && last && last.payload === payload && time >= last.time && time-last.time < 1000000) {
      // Signed 32-bit delta handles timestamp wrap (RFC 3550, section 6.4.1).
      const delta = (timestamp-last.timestamp) | 0
      const variation = Math.abs((time-last.time)/1000 - delta*1000/this.clock)
      if (variation > 5000 || !delta) {
        if (variation > 5000) bin.resets++
        this.jitter = 0
      } else {
        this.jitter += (variation-this.jitter)/16
        bin.jitter = Math.max(bin.jitter ?? 0,Number(this.jitter.toFixed(4)))
        bin.variation = Math.max(bin.variation ?? 0,Number(variation.toFixed(4)))
      }
    } else this.jitter = 0
    this.last = { time,timestamp,payload }
  }
}

export function readMetrics(source: Iterable<Buffer>, streams?: Stream[], limit = 2000, sampleLimit = 20000) {
  const lookup = new Map<string,RtpQuality | null>()
  for (const stream of streams ?? []) {
    const key = streamKey(stream)
    lookup.set(key,lookup.has(key) ? null : new RtpQuality(stream.clock))
  }
  let samples = 0
  const result: RtcpCapture = { reports:[], skipped:0, limited:false, partial:false }
  try {
    for (const { time,record } of capture(source).packets) {
      try {
        const udp = mediaUdp(record.subarray(16),record.readUInt32LE(12))
        if (!udp) continue
        const { endpoints,data } = udp
        const pt = data[1]!
        if (pt !== 200 && pt !== 201) {
          if (!streams || data.length < 12 || (pt >= 192 && pt <= 223)) continue
          const state = lookup.get(streamKey({ ...endpoints, ssrc:data.readUInt32BE(8) }))
          if (!state) continue
          if (!state.bins.has(Math.floor(time/1000000)) && ++samples > sampleLimit) { result.limited = true; break }
          state.add(time,data.readUInt16BE(2),data.readUInt32BE(4),pt & 127)
          continue
        }
        for (const row of controlBlocks(data).reports) {
          if (result.reports.length === limit) { result.limited = true; break }
          result.reports.push({ ...row,...endpoints,time })
        }
        if (result.limited && !streams) break
      } catch (error) {
        if (!(error instanceof Invalid)) throw error
        result.skipped++
      }
    }
  } catch (error) {
    if (!(error instanceof Invalid) || (!result.reports.length && !streams)) throw error
    result.partial = true
  }
  return { ...result, streams:streams?.map(s => ({
    ...s, samples:[...lookup.get(streamKey(s))?.bins.values() ?? []].filter(b => b.received),
  })) }
}
