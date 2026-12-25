import { closeSync, openSync, readSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { frameData } from '../../shared/sipFrame.ts'
import { capture, Invalid, Missing, Unsupported } from './capture.ts'
import { mediaUdp, streamKey, type Identity } from './metrics.ts'

const rate = 16000
const staticTypes=new Map<number,Encoding>([[0,'pcmu'],[3,'gsm'],[8,'pcma'],[9,'g722'],[18,'g729']])
type Encoding = 'opus' | 'pcma' | 'pcmu' | 'g722' | 'gsm' | 'g729'
type Side = 0 | 1
type Direction = Identity & { direction: number | null }
type Decoder = { pcm(payload: Buffer): Buffer, close(): void }

// Use only the response headers of a complete SIP message, never a 200
// from another leg, an OPTIONS reply or text embedded in a message body.
function answered(frame:Buffer,callId:string) {
  const data = frameData(frame)
  if (!data || data.truncated) return false
  const message = data.bytes.toString('utf8')
  const end = message.search(/\r?\n\r?\n/)
  if (end<0 || !/^SIP\/2\.0 2\d\d(?:[ \t]|\r?\n)/.test(message)) return false
  const headers = message.slice(0,end).split(/\r?\n/)
  const ids = headers.filter(h=>/^(?:Call-ID|i)[ \t]*:/i.test(h))
  const seq = headers.filter(h=>/^CSeq[ \t]*:/i.test(h))
  return ids.length===1 && ids[0]!.slice(ids[0]!.indexOf(':')+1).trim()===callId &&
    seq.length===1 && /^CSeq[ \t]*:[ \t]*\d+[ \t]+INVITE[ \t]*$/i.test(seq[0]!)
}

export function audioTypes(source: Iterable<Buffer>, answer?:{callId:string,time?:number}) {
  const types = new Map<number,Encoding>()
  const blocked = new Set<number>()
  const secure = { offered:false, accepted:false, plain:false }
  function map(pt:number,encoding:Encoding) {
    if (types.has(pt) && types.get(pt)!==encoding) blocked.add(pt)
    types.set(pt,encoding)
  }
  for (const { time,record } of capture(source).packets) {
    if (answer && (answer.time===undefined || time<answer.time) && answered(record.subarray(16),answer.callId))
      answer.time=time
    const packet = record.toString('latin1',16)
    // An SRTP line with port 0 is a refusal. A best-effort offer lists both
    // profiles, and the call is plain when the answer takes the plain one.
    const reply = /SIP\/2\.0 [1-6]\d\d[ \t\r\n]/.test(packet)
    if (/m=audio [1-9]\d* \S*SAVP/i.test(packet)) {
      secure.offered = true
      if (reply) secure.accepted = true
    }
    if (reply && /m=audio [1-9]\d* RTP\/AVPF?[ \t]/i.test(packet)) secure.plain = true
    for (const line of packet.split(/\r?\n/)) {
      const offer=/m=audio \d+ RTP\/AVPF?[ \t]+([\d \t]+)/i.exec(line)
      for (const id of offer?.[1]?.trim().split(/\s+/) ?? []) {
        const codec=staticTypes.get(Number(id))
        if(codec) map(Number(id),codec)
      }
      const match=/a=rtpmap:(\d{1,3})[ \t]+(\S+)/i.exec(line)
      if (!match) continue
      const pt=Number(match[1]), format=match[2]!.toLowerCase()
      if (pt>127) continue
      if (pt>=96 && /^opus\/48000(?:\/[12])?$/.test(format)) map(pt,'opus')
      else {
        const name=/^(pcmu|pcma|gsm|g722|g729)\/8000(?:\/1)?$/.exec(format)?.[1] as Encoding|undefined
        if(name && (pt>=96 || staticTypes.get(pt)===name)) map(pt,name)
        else blocked.add(pt)
      }
    }
  }
  if (secure.accepted || (secure.offered && !secure.plain)) throw new Unsupported('Encrypted media')
  for (const id of blocked) types.delete(id)
  if (!types.size) throw new Unsupported('No supported audio mapping')
  return types
}

export function parseRtp(packet: Buffer, types: Map<number,Encoding>, sensor: string, order?:ChannelOrder) {
  let udp
  try { udp = mediaUdp(packet) } catch (e) {
    if (e instanceof Invalid) return
    throw e
  }
  if (!udp) return
  const { data, endpoints } = udp
  if (data.length < 12 || !types.has(data[1]! & 127)) return
  const flags = data[0]!
  let start = 12+4*(flags & 15)
  if (flags & 16) {
    if (start+4 > data.length) return
    start += 4+4*data.readUInt16BE(start+2)
  }
  const end = data.length - (flags & 32 ? data[data.length-1]! : 0)
  if (start >= end) return
  const identity={...endpoints,ssrc:data.readUInt32BE(8)}
  const side=order?.side(identity) ?? (sensor===endpoints.source ? 1 : sensor===endpoints.destination ? 0 : undefined)
  if(side===undefined) return
  return { side, encoding:types.get(data[1]! & 127)!, identity,
    sequence:data.readUInt16BE(2), timestamp:data.readUInt32BE(4), payload:data.subarray(start,end) }
}

// Expand each G.711 octet to linear PCM and duplicate the 8 kHz sample
// on the 16 kHz timeline shared with Opus and the other channel.
export function linearSample(octet:number, law:'pcma'|'pcmu') {
  const a=law==='pcma'
  const value=octet ^ (a?0x55:0xff)
  const segment=(value>>4)&7, quant=value&15
  if (a) {
    const sample=((quant<<4)+8+(segment ? 256 : 0)) << Math.max(0,segment-1)
    return value & 128 ? sample : -sample
  }
  const sample=(((quant<<3)+132)<<segment)-132
  return value & 128 ? -sample : sample
}

function audioDecoder(encoding:Encoding):Decoder {
  if (encoding==='opus') return opusDecoder()
  if (encoding==='g722' || encoding==='gsm' || encoding==='g729') {
    try { return speechDecoder(encoding) } catch { throw new Unsupported('Codec library unavailable') }
  }
  return {
    pcm(payload) {
      if (payload.length>8000) return Buffer.alloc(0)
      const pcm=Buffer.alloc(payload.length*4)
      for (const [i,value] of payload.entries()) {
        const sample=linearSample(value,encoding)
        pcm.writeInt16LE(sample,4*i)
        pcm.writeInt16LE(sample,4*i+2)
      }
      return pcm
    },
    close() {},
  }
}

function loadOpus() {
  const koffi: typeof import('koffi') = createRequire(import.meta.url)('koffi')
  const lib = koffi.load('libopus.so.0')
  const init = lib.func('void *opus_decoder_create(int rate, int channels, _Out_ int *error)')
  const destroy = lib.func('void opus_decoder_destroy(void *state)')
  const decode = lib.func('int opus_decode(void *state, const void *input, int len, void *pcm, int frames, int fec)')
  return { init,destroy,decode }
}

let opus: ReturnType<typeof loadOpus> | undefined
function opusDecoder(): Decoder {
  const { init,destroy,decode } = opus ??= loadOpus()
  const frames = rate*120/1000
  const samples = Buffer.alloc(frames*2)
  const error = [0]
  const state = init(rate,1,error)
  if (!state || error[0]) throw new Error('Opus decoder init')
  return {
    pcm(payload) {
      const count = decode(state,payload,payload.length,samples,frames,0)
      return samples.subarray(0,Math.max(0,count*2))
    },
    close() { destroy(state) },
  }
}

// One native context per stream. RTP uses an 8 kHz clock for G.722 even
// though its PCM output is 16 kHz. GSM and G.729 emit 8 kHz mono samples.
function speechDecoder(codec:'g722'|'gsm'|'g729'):Decoder {
  const koffi: typeof import('koffi') = createRequire(import.meta.url)('koffi')
  if(codec==='g722') {
    const lib=koffi.load('libspandsp.so.2')
    const init=lib.func('void *g722_decode_init(void *, int, int)')
    const decode=lib.func('int g722_decode(void *, void *, const void *, int)')
    const free=lib.func('int g722_decode_free(void *)')
    const state=init(null,64000,0)
    if(!state) throw new Unsupported()
    return {pcm(data) {
      if(data.length>8000) return Buffer.alloc(0)
      const pcm=Buffer.alloc(data.length*4)
      return decode(state,pcm,data,data.length)===data.length*2 ? pcm : Buffer.alloc(0)
    },close(){free(state)}}
  }
  const gsm=codec==='gsm'
  const lib=koffi.load(gsm?'libgsm.so.1':'libbcg729.so.0')
  const init=lib.func(gsm?'void *gsm_create(void)':'void *initBcg729DecoderChannel(void)')
  const free=lib.func(gsm?'void gsm_destroy(void *)':'void closeBcg729DecoderChannel(void *)')
  const decode=lib.func(gsm?'int gsm_decode(void *, const void *, void *)':
    'void bcg729Decoder(void *, const void *, uint8_t, uint8_t, uint8_t, uint8_t, void *)')
  const state=init()
  if(!state) throw new Unsupported()
  const size=gsm?33:10,samples=gsm?160:80
  const mono=Buffer.alloc(samples*2)
  return {pcm(data) {
    const tail=data.length%size
    // A two-byte silence descriptor may follow complete G.729 frames.
    if(tail && (gsm || tail!==2) || data.length>size*100) return Buffer.alloc(0)
    const pcm=Buffer.alloc(Math.ceil(data.length/size)*samples*4)
    let dest=0
    for(let i=0;i<data.length;i+=size) {
      const frame=data.subarray(i,i+size)
      if(gsm) {
        if((frame[0]!>>4)!==13 || decode(state,frame,mono)!==0) return Buffer.alloc(0)
      } else decode(state,frame,frame.length,0,Number(frame.length===2),0,mono)
      for(let j=0;j<mono.length;j+=2) {
        const value=mono.readInt16LE(j)
        pcm.writeInt16LE(value,dest)
        pcm.writeInt16LE(value,dest+2)
        dest+=4
      }
    }
    return pcm
  },close(){free(state)}}
}

// Label only unambiguous streams that actually contributed decoded audio.
export class ChannelOrder {
  private lookup = new Map<string,number | null>()
  private sides = [new Set<number | null>(),new Set<number | null>()] as const

  constructor(streams: Direction[]) {
    for (const stream of streams) {
      const key = streamKey(stream)
      this.lookup.set(key,this.lookup.has(key) ? null : stream.direction)
    }
  }
  side(identity:Identity):Side|undefined {
    const direction=this.lookup.get(streamKey(identity))
    return direction===4 ? 0 : direction===8 ? 1 : undefined
  }
  add(side: Side, identity: Identity) {
    this.sides[side].add(this.lookup.get(streamKey(identity)) ?? null)
  }
  result() {
    const [left,right] = this.sides
    if (left.size !== 1 || right.size !== 1) return ''
    if (left.has(4) && right.has(8)) return 'AB'
    if (left.has(8) && right.has(4)) return 'BA'
    return ''
  }
}

function wavHeader(frames: number) {
  const data = Buffer.alloc(44)
  data.write('RIFF')
  data.writeUInt32LE(36+frames*4,4)
  data.write('WAVEfmt ',8)
  data.writeUInt32LE(16,16)
  data.writeUInt16LE(1,20)
  data.writeUInt16LE(2,22)
  data.writeUInt32LE(rate,24)
  data.writeUInt32LE(rate*4,28)
  data.writeUInt16LE(4,32)
  data.writeUInt16LE(16,34)
  data.write('data',36)
  data.writeUInt32LE(frames*4,40)
  return data
}

interface AudioStream {
  encoding: Encoding
  decoder: Decoder
  origin: number
  base: number
  end: number
  last?: { sequence:number, timestamp:number }
}
interface Channel {
  fd: number
  length: number
  streams: Map<string,AudioStream>
}

// Only read back samples where two distinct sources overlap. The signed
// sum saturates rather than wrapping at the limits of 16-bit PCM.
function mix(channel:Channel, index:number, pcm:Buffer) {
  const overlap = Math.min((channel.length-index)*2,pcm.length)
  if (overlap>0) {
    const previous = Buffer.alloc(overlap)
    if (readSync(channel.fd,previous,0,overlap,index*2)!==overlap) throw new Invalid('Short PCM read')
    for (let i=0;i<overlap;i+=2) {
      const sum = pcm.readInt16LE(i)+previous.readInt16LE(i)
      pcm.writeInt16LE(Math.max(-32768,Math.min(32767,sum)),i)
    }
  }
  if (writeSync(channel.fd,pcm,0,pcm.length,index*2) !== pcm.length) throw new Invalid('Short PCM write')
  channel.length = Math.max(channel.length,index+pcm.length/2)
}

// Opus is stateful. Reorder before decoding, retaining capture-time slots
// and exchanging packets only within the same transport endpoints and SSRC.
function* orderedAudio(rtp:Iterable<Buffer>, types:Map<number,Encoding>, sensor:string, after?:number, order?:ChannelOrder) {
  type Slot = { time:number, key:string, parsed:NonNullable<ReturnType<typeof parseRtp>> }
  const pending: Slot[] = []
  for (const { time,record } of capture(rtp).packets) {
    if (after!==undefined && time<after) continue
    const parsed = parseRtp(record.subarray(16),types,sensor,order)
    if (!parsed) continue
    while (pending.length && (time-pending[0]!.time>100000 || pending.length>=128)) yield pending.shift()!
    // Avoid retaining oversized Ethernet padding while a small payload waits.
    if (record.length>65536) parsed.payload=Buffer.from(parsed.payload)
    const key = streamKey(parsed.identity)
    let slot = {time,key,parsed}
    pending.push(slot)
    for (let i=pending.length-2;i>=0;i--) {
      const previous = pending[i]!
      if (previous.key!==key) continue
      const ahead = (previous.parsed.sequence-parsed.sequence)&65535
      if (!ahead || ahead>100) break
      slot.parsed=previous.parsed
      previous.parsed=parsed
      slot=previous
    }
  }
  yield* pending
}

// Sparse channel files preserve silence without keeping the whole call in RAM.
// The server removes the private directory on success, error or cancellation.
export function* convert(folder: string, sensor: string, sip: Iterable<Buffer>, rtp: Iterable<Buffer>,
  order?: ChannelOrder, createDecoder: (encoding:Encoding) => Decoder = audioDecoder, afterConnect?:string) {
  const answer:{callId:string,time?:number}|undefined = afterConnect===undefined ? undefined : {callId:afterConnect}
  const types = audioTypes(sip,answer)
  if (answer && answer.time===undefined) throw new Missing('No matching INVITE answer')
  const channels: Channel[] = []
  try {
    for (const side of [0,1]) {
      channels.push({ fd:openSync(join(folder,'channel-'+side+'.pcm'),'wx+',0o600), length:0, streams:new Map() })
    }
    let first: number | undefined
    for (const {time,key,parsed} of orderedAudio(rtp,types,sensor,answer?.time,order)) {
      const { side,identity,sequence,timestamp,payload,encoding } = parsed
      const clock=encoding==='opus'?48000:8000
      const channel = channels[side]!
      first ??= time
      const offset = Math.max(0,Math.floor((time-first)*rate/1000000))
      if (offset > rate*4*3600) throw new Invalid('Capture exceeds four hours')
      let stream = channel.streams.get(key)
      if (stream) channel.streams.delete(key)
      if (stream?.encoding !== encoding) {
        stream?.decoder.close()
        // Bound native decoder state even for captures with a changing SSRC.
        if (channel.streams.size >= 64) {
          const oldest = channel.streams.keys().next().value!
          channel.streams.get(oldest)!.decoder.close()
          channel.streams.delete(oldest)
        }
        stream = { encoding, decoder:createDecoder(encoding), origin:timestamp, base:offset, end:0 }
      }
      channel.streams.set(key,stream)
      let index = stream.base + Math.floor(((timestamp-stream.origin) >>> 0)*rate/clock)
      // Compare against capture time, not the previous timestamp alone:
      // DTX can leave a genuine multi-second gap. A late packet is not a
      // clock restart, and a 32-bit timestamp wrap is normal progression.
      const last = stream.last
      const step = last ? (sequence-last.sequence)&65535 : 0
      if (last && (step>=65536-100 || timestamp===last.timestamp)) continue
      const backwards = last && step>0 && ((timestamp-last.timestamp)|0)<0
      if (backwards || Math.abs(index-offset) > rate/5) {
        index = stream.base = Math.max(offset,stream.end)
        stream.origin = timestamp
      }
      if (index < stream.end) continue
      const pcm = stream.decoder.pcm(payload)
      if (!pcm.length) continue
      mix(channel,index,pcm)
      stream.end = index+pcm.length/2
      stream.last = {sequence,timestamp}
      order?.add(side,identity)
    }
    const frames = Math.max(...channels.map(c => c.length))
    if (!frames) throw new Unsupported('No decodable RTP')
    yield wavHeader(frames)
    for (let start = 0; start < frames; start += rate) {
      const n = Math.min(rate,frames-start)
      const stereo = Buffer.alloc(n*4)
      for (const [side,channel] of channels.entries()) {
        const length = Math.min(n,channel.length-start)*2
        if (length <= 0) continue
        const mono = Buffer.alloc(length)
        if (readSync(channel.fd,mono,0,length,start*2) !== length) throw new Invalid('Short PCM read')
        for (let i = 0; i < length; i += 2) stereo.writeInt16LE(mono.readInt16LE(i),2*i+side*2)
      }
      yield stereo
    }
  } finally {
    for (const channel of channels) {
      for (const stream of channel.streams.values()) stream.decoder.close()
      closeSync(channel.fd)
    }
  }
}
