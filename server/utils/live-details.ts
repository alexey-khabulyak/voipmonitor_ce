import type { CallIdField } from './cdr-extra.ts'
import { isIP } from 'node:net'
import { sql } from 'kysely'
import type { LiveCall, LiveCodec, LiveCdr, LivePacket, LiveDetail } from '../../shared/live.ts'
import { legIdentifier } from './call-legs.ts'
import { sqlDate } from './filters.ts'
import { liveParties, liveReference } from './live-calls.ts'
import type { Visibility } from '../../shared/visibility.ts'
import { visibilityCondition } from './visibility.ts'

export type DetailData = Omit<LiveDetail,'channel'>

function endpoint(host:unknown, port:unknown) {
  if (typeof host !== 'string' || !isIP(host)) return ''
  const n = Number(port)
  if (!Number.isInteger(n) || n < 1 || n > 65535) return host
  return (isIP(host) === 6 ? '[' + host + ']' : host) + ':' + n
}

function packet(value:unknown): LivePacket | undefined {
  if (!value || typeof value !== 'object') return
  const p = value as Record<string,unknown>
  if (typeof p.sip !== 'string' || typeof p.time !== 'number' || !Number.isSafeInteger(p.time) || p.time <= 0) return
  // Only expose the request method or response code, never the URI or reason phrase.
  const method = /^([A-Z][A-Z0-9._+-]{0,31})\s+\S+\s+SIP\/2\.0\s*$/.exec(p.sip)?.[1] ?? ''
  const response = /^SIP\/2\.0\s+([1-6]\d\d)(?:\s|$)/.exec(p.sip)
  if (!method && !response) return
  const from = endpoint(p.src_ip,p.src_port), to = endpoint(p.dst_ip,p.dst_port)
  if (!from || !to) return
  return { time:p.time, from, to, method, code:response ? Number(response[1]) : null,
    cseq:typeof p.cseq_n === 'number' && Number.isSafeInteger(p.cseq_n) && p.cseq_n >= 0 ? p.cseq_n : null,
    bytes:typeof p.sip_len === 'number' && Number.isInteger(p.sip_len) && p.sip_len > 0 ? p.sip_len : 0 }
}

export function liveCodec(a:unknown,b:unknown, hasMedia:boolean):LiveCodec {
  if (!hasMedia || (a === -1 && b === -1)) return 'no-rtp'
  // This sensor mixes both directions using the caller's G.711 law.
  if ((a !== 0 && a !== 8) || (b !== a && b !== -1 && b != null)) return 'unsupported'
  return a === 8 ? 'PCMA' : 'PCMU'
}

export function parseLiveInfo(raw:string, row:LiveCall, visible?: (row:LiveCall) => boolean): DetailData {
  if (raw === 'call not found') return {state:'unavailable'}
  const { call, sip_packets:input, rtp_streams:streams } = JSON.parse(raw)
  // The sensor can reuse a reference between listcalls and active_call_info.
  const ref = liveReference(row)
  if (!ref || String(call?.callreference) !== ref || String(call.callid ?? '') !== row.callId ||
      Number(call.calldate_num)*1000 !== row.started) return {state:'unavailable'}
  if (visible) {
    const keys=Object.keys(call).filter(key=>key.startsWith('custom_header_'))
    if (!visible({ ...row, ...liveParties(key => call[key],keys) })) return {state:'unknown'}
  }
  if (typeof input === 'string' && input.includes('disabled')) return {state:'disabled'}
  if (!Array.isArray(input)) return {state:'unavailable'}
  const packets = input.slice(-500).map(packet).filter((p):p is LivePacket => !!p).sort((a,b)=>a.time-b.time)
  const audio = packets.some(p=>p.method==='BYE' || p.method==='CANCEL') ? 'ended'
    : liveCodec(call.callercodec,call.calledcodec,Array.isArray(streams) && streams.length > 0)
  return {state:'active', packets, audio, omitted:input.length-packets.length}
}

export function liveCdrQuery(row: LiveCall, scopes?: Visibility[], idField:CallIdField = 'n.fbasename') {
  const id = legIdentifier(row.callId)
  if (!id) return
  const start = sqlDate(new Date(row.started-2000)), end = sqlDate(new Date(row.started+2000))
  return sql<LiveCdr>`
    select c.ID,c.calldate,c.caller,c.called,c.duration,c.lastSIPresponseNum
    from cdr c join cdr_next n on n.cdr_ID=c.ID and n.calldate=c.calldate
    where ${row.sensorId===0 ? sql`(c.id_sensor is null or c.id_sensor=0)` : sql`c.id_sensor=${row.sensorId}`} and c.calldate between ${start} and ${end}
      and ${visibilityCondition(scopes, 'c')}
      and hex(${sql.ref(idField)})=hex(${id})
    order by c.calldate,c.ID limit 21`
}
