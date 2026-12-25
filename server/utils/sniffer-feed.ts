import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { captureLimit, type CaptureOptions, type CaptureFrame, type CaptureEnd, type CaptureRow } from '../../shared/sniffer.ts'
import { captureRecord, type SnifferPcap } from './sniffer-pcap.ts'
import type { endpointVisibility } from './visibility.ts'
import { sipMethods } from '../../shared/cdrSearch.ts'
import { maskedNumber } from './number-mask.ts'
import { parseSipCapture, sipParties } from './sip-flow.ts'

export type SnifferSlot = number
const active = new Set<SnifferSlot>()
export type SnifferPolicy = ReturnType<typeof endpointVisibility>
type IO = {
  slots:readonly SnifferSlot[]
  policy?:SnifferPolicy
  pcap?:SnifferPcap
  // Creates a missing table and clears old packets. False leaves the slot unused.
  prepare?:(slot:SnifferSlot)=>Promise<boolean>
  status:(slot:SnifferSlot)=>Promise<string>
  start:(slot:SnifferSlot, parameters:Record<string,string|number>)=>Promise<unknown>
  stop:(slot:SnifferSlot)=>Promise<unknown>
  cursor:(slot:SnifferSlot)=>Promise<{ id:string, since:number }>
  read:(slot:SnifferSlot, id:string)=>Promise<{ id:string, data:Buffer }[]>
}

function owner(result:string, token:string) {
  if (/^0(?: |$)/.test(result)) return 'free'
  if (!result.startsWith('1 ')) throw new Error('Invalid capture state')
  const state = JSON.parse(result.slice(2))
  return state?.vmui === token ? 'ours' : 'other'
}

export function sniffPacket(data:Buffer, since:number, options:CaptureOptions, archive?:SnifferPcap,
  policy?:SnifferPolicy, remaining=captureLimit):CaptureRow[] {
  const mask = policy?.numberMask
  if (mask && options.number) return []
  const record = captureRecord(data,since,options)
  if (!record) return []
  const flow = parseSipCapture(record.pcap,false,'en',!!policy)
  const rows:CaptureRow[] = []
  if (policy) {
    // PCAP contains the original frame. No part of a mixed TCP segment may be released.
    if (!flow?.messages.length || flow.partial || flow.limited || flow.skipped || flow.messages.length>remaining) return []
    for (const packet of flow.messages) {
      const parties = sipParties(packet)
      if (!parties || (options.type && options.type!==packet.method)) return []
      const numbers = [parties.caller, parties.called]
      if (options.number && !numbers.some(n=>n.includes(options.number))) return []
      if (!policy.match(options.sensor,packet.from,packet.to,numbers)) return []
      if (mask) {
        // Never forward the SIP start line, reason, arbitrary method tokens or raw headers.
        const { time, from, to, transport, captureSource, code } = packet
        const method = sipMethods.find(name=>name===packet.method) ?? ''
        rows.push({ masked:true, time, from, to, transport, captureSource, code, method,
          caller:maskedNumber(parties.caller,mask), called:maskedNumber(parties.called,mask) })
      }
    }
    if (mask) {
      // Count the frame only after every message in the TCP segment passed the policy.
      archive?.countPacket()
      return rows
    }
  }
  archive?.add(record.time,record.pcap)
  for (const message of flow?.messages ?? []) {
    const callId = /^(?:Call-ID|i):[ \t]*(.*)$/im.exec(message.headers)?.[1]?.trim() ?? ''
    rows.push({ ...message,callId })
  }
  return rows
}

export async function runSniffer(io:IO, options:CaptureOptions, signal:AbortSignal,
  emit:(frame:CaptureFrame)=>void, period=600):Promise<CaptureEnd> {
  if (io.policy && (!io.policy.sensor(options.sensor) || (io.policy.numberMask && options.number))) return 'denied'
  const token = randomBytes(16).toString('hex')
  let slot:SnifferSlot | undefined
  if (!io.slots.length) return 'unavailable'
  let busy = false
  for (const uid of io.slots) {
    if (active.has(uid)) { busy = true; continue }
    active.add(uid)
    try {
      if (owner(await io.status(uid),token) !== 'free') busy = true
      else if (!io.prepare || await io.prepare(uid)) { slot = uid; break }
    } finally { if (!slot) active.delete(uid) }
  }
  if (!slot) return busy ? 'busy' : 'unavailable'
  const uid = slot
  let started = false, delivered = 0, examined = 0
  let reason:CaptureEnd = 'error'
  let cursor:Awaited<ReturnType<IO['cursor']>>
  const full = () => delivered>=captureLimit || examined>=2*captureLimit
  async function readBatch() {
    const batch = await io.read(uid,cursor.id)
    const rows:CaptureRow[] = []
    let skipped = 0
    for (const row of batch) {
      cursor.id = row.id
      if (io.pcap?.released) break
      const messages = sniffPacket(row.data,cursor.since,options,io.pcap,io.policy,captureLimit-delivered-rows.length)
      // A filtered packet must not generate a frame, a skip count or a premature limit.
      if (io.policy && !messages.length) continue
      if (!messages.length) skipped++
      rows.push(...messages.slice(0,captureLimit-delivered-rows.length))
      examined++
      if (delivered+rows.length >= captureLimit || examined>=2*captureLimit) break
    }
    if (rows.length || skipped) emit({state:'data',rows,skipped,packets:io.pcap?.count ?? 0})
    delivered += rows.length
    return batch.length
  }
  try {
    cursor = await io.cursor(uid)
    if (signal.aborted) return 'stopped'
    const timeout = AbortSignal.timeout(options.seconds * 1000)
    const end = AbortSignal.any([signal,timeout])
    started = true
    await io.start(uid,{
      vmui:token, timeout:options.seconds, filter_sensor_id:options.sensor,
      filter_ip:options.ip, filter_number:options.number, filter_port:options.port ?? '',
      filter_sip_type:options.type.slice(0,1)
    })
    if (owner(await io.status(uid),token) !== 'ours') throw new Error('Start failed')
    emit({state:'running',seconds:options.seconds})
    let verify = Date.now()+3000
    while (!end.aborted) {
      if (Date.now() >= verify) {
        if (owner(await io.status(uid),token) !== 'ours') throw new Error('Capture stopped')
        verify = Date.now()+3000
      }
      const count = await readBatch()
      if (full()) { reason='limit'; break }
      await delay(count === 16 ? 25 : period,undefined,{signal:end}).catch(()=>{})
    }
    if (end.aborted && !full()) reason = signal.aborted ? 'stopped' : 'expired'
  } catch { reason = signal.aborted ? 'stopped' : 'error' }
  finally {
    if (started) {
      let confirmed = false, foreign = false
      for (let attempt=0;attempt<3 && !confirmed;attempt++) {
        try {
          const before = owner(await io.status(uid),token)
          if (before === 'ours') await io.stop(uid)
          const after = owner(await io.status(uid),token)
          foreign = before==='other' || after==='other'
          confirmed = after !== 'ours'
        } catch { await delay(200) }
      }
      if (!confirmed) reason = 'unconfirmed'
      // The sensor's SQL writer is asynchronous. Hold the slot while draining its queue.
      else if (!foreign && io.pcap && !io.pcap.released && (reason==='expired' || reason==='stopped')) {
        try {
          const until = Date.now()+2000
          while (Date.now()<until && !full() && !io.pcap.released) {
            if (await readBatch() < 16) await delay(250)
          }
          if (!io.pcap.released && !full()) await readBatch()
          if (full()) reason='limit'
        } catch { reason='error' }
      }
    }
    active.delete(uid)
  }
  return reason
}
