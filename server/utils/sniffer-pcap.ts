import type { CaptureOptions } from '../../shared/sniffer.ts'
import { frameData } from './sip-flow.ts'

// The sensor stores '#', one little-endian Ethernet PCAP (one frame), then '#'.
// Validate the record before copying any unredacted bytes into the session.
export function captureRecord(data:Buffer, since:number, options:CaptureOptions) {
  if (data.length < 56 || data.length > 10042 || data[0] !== 35 || data.at(-1) !== 35) return
  const pcap = data.subarray(1,-1)
  if (pcap.readUInt32LE(0)!==0xa1b2c3d4 || pcap.readUInt16LE(4)!==2 ||
      pcap.readUInt16LE(6)!==4 || pcap.readUInt32LE(20)!==1) return
  const micros = pcap.readUInt32LE(28)
  const time = pcap.readUInt32LE(24)*1e6+micros
  const length = pcap.readUInt32LE(32)
  if (micros>=1e6 || time<since || length!==pcap.length-40 || length>pcap.readUInt32LE(36)) return
  if (options.ip || options.port) {
    const frame = frameData(pcap.subarray(40))
    if (!frame) return
    const endpoints = [frame.from,frame.to].map(value=>value.split(':'))
    if (options.ip && !endpoints.some(([ip])=>ip===options.ip)) return
    if (options.port && !endpoints.some(([,port])=>Number(port)===options.port)) return
  }
  return {time,pcap}
}

export class SnifferPcap {
  private records:{time:number,record:Buffer}[]=[]
  private closed=false
  private packets=0
  private readonly retain:boolean
  constructor(retain=true) { this.retain=retain }
  get count() { return this.packets }
  get released() { return this.closed }
  countPacket() {
    if (!this.closed) this.packets++
  }
  add(time:number,pcap:Buffer) {
    if (this.closed) return
    this.countPacket()
    if (this.retain) this.records.push({time, record:Buffer.from(pcap.subarray(24))})
  }
  release() {
    this.closed=true
    this.packets=0
    this.records=[]
  }
  file() {
    if (!this.records.length) return
    // Do not inherit the sensor's 3200-byte snaplen. Saved frames can be up to 10000.
    const header=Buffer.from('d4c3b2a1020004000000000000000000ffff000001000000','hex')
    const sorted=this.records.slice().sort((a,b)=>a.time-b.time)
    return Buffer.concat([header,...sorted.map(r=>r.record)])
  }
}
