import { sensorPoll } from './sensor-poll.ts'
import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { isPublicIp, type GeoPlace } from '../../shared/callMap.ts'
import type { LiveCall, LiveStatus, LiveUpdate } from '../../shared/live.ts'
import { validVlanId } from '../../shared/visibility.ts'

// Preserve policy fields in server-side copies without adding them to WebSocket JSON.
export const liveVlan=Symbol('vlan')
export const liveDomains=Symbol('domains')
export const liveHeaders=Symbol('cdrHeaders')

// The Manager reference must never be serialized into list or detail frames.
const references = new WeakMap<LiveCall,string>()
export function liveReference(row:LiveCall) { return references.get(row) }

type Source = { id: number, name: string }
export type CallSnapshot = { calls: Map<string, LiveCall>, status: LiveStatus, failedIds?: number[], limitedIds?: number[], locate?: (ip:string) => GeoPlace | undefined }

function ip(value: unknown) {
  if (typeof value === 'string' && isIP(value) === 4) return value === '0.0.0.0' ? '' : value
  const n = Number(value)
  if (!Number.isInteger(n) || n <= 0 || n > 0xffffffff) return ''
  return [24,16,8,0].map(shift => (n >>> shift) & 255).join('.')
}

function headerValues(get:(name:string)=>unknown,headerKeys:string[]) {
  if (!headerKeys.length) return
  const headers=new Map<string,string>()
  for (const key of headerKeys) {
    const value=get(key)
    if (typeof value==='string' && /^[\x20-\x7e]*$/.test(value)) headers.set(key,value)
  }
  return headers
}

// Both Manager responses carry the same party fields. A reference can stay
// stable while a redirect changes the called number or SIP endpoints.
export function liveParties(get: (name:string) => unknown, headerKeys:string[]) {
  const vlan=get('vlan')
  const domains=[get('callerdomain'),get('calleddomain')].filter((v):v is string =>
    typeof v==='string' && v.length<=255 && /^[a-zA-Z0-9.-]+$/.test(v))
  const proxies = [...new Set(String(get('sipproxies') ?? '').split(',').map(p => p.trim()).filter(p => isIP(p)))]
  return { caller:String(get('caller') ?? '').slice(0,255), called:String(get('called') ?? '').slice(0,255),
    source:ip(get('callerip')), destination:ip(get('calledip')), proxies,
    [liveHeaders]:headerValues(get,headerKeys), [liveDomains]:domains, [liveVlan]:validVlanId(vlan)?Number(vlan):null }
}

export function parseLiveCalls(raw: string, sensor: Source) {
  const table: unknown = JSON.parse(raw)
  if (!Array.isArray(table) || !Array.isArray(table[0])) throw new Error('Invalid listcalls')
  const header = table[0] as string[]
  const positions=new Map<string,number>()
  for (const [i,key] of header.entries()) {
    if (typeof key!=='string') throw new Error('Invalid listcalls header')
    // A duplicated column has no unambiguous value for access checks.
    positions.set(key,positions.has(key)?-1:i)
  }
  const headerKeys=header.filter(key=>key.startsWith('custom_header_'))
  for (const key of ['callreference','calldate_num','caller','called','duration','connect_duration','lastSIPresponseNum'])
    if ((positions.get(key) ?? -1)<0) throw new Error('Missing listcalls column')
  const rows: LiveCall[] = []
  let total = 0
  for (const row of table.slice(1)) {
    if (!Array.isArray(row)) throw new Error('Invalid listcalls row')
    if (row[0]?.total != null) { total = Number(row[0].total); continue }
    const get = (key: string) => row[positions.get(key) ?? -1]
    const text = (key: string) => String(get(key) ?? '').slice(0,255)
    const started = Number(get('calldate_num')) * 1000
    const seconds = Number(get('duration'))
    if (!text('callreference') || !Number.isSafeInteger(started) || started <= 0 || !Number.isFinite(seconds))
      throw new Error('Invalid call')
    // Manager call references may contain process addresses. Keep them on the server.
    const callId = String(get('callid') ?? '')
    const id = sensor.id + '-' + createHash('sha256').update(JSON.stringify([
      started, text('callreference'), callId
    ])).digest('hex').slice(0,24)
    const sip = Number(get('lastSIPresponseNum'))
    const code = Number.isInteger(sip) && sip >= 100 && sip <= 699 ? sip : null
    rows.push({ id, callId, ...liveParties(get,headerKeys), started, sensorId:sensor.id, sensor:sensor.name, seconds:Math.max(0,Math.floor(seconds)),
      code, connected:Number(get('connect_duration')) > 0 || (code != null && code >= 200 && code < 300) })
    references.set(rows[rows.length-1]!,text('callreference'))
  }
  return { rows, limited:total > rows.length }
}

// A sensor that failed or truncated its reply says nothing about the calls it
// left out. Only a complete list is evidence that a call is over.
export function sensorUnknown(snapshot: Pick<CallSnapshot, 'status' | 'failedIds' | 'limitedIds'>, sensorId: number) {
  return !snapshot.status.sensors.length || !!snapshot.failedIds?.includes(sensorId) || !!snapshot.limitedIds?.includes(sensorId)
}

export async function collectCalls<T extends Source>(sensors: T[], read: (sensor:T) => Promise<string>,
  cache?: { poll:ReturnType<typeof sensorPoll<ReturnType<typeof parseLiveCalls>>>, revision:number, signal:AbortSignal }): Promise<CallSnapshot> {
  const poll = cache?.poll ?? sensorPoll<ReturnType<typeof parseLiveCalls>>(0)
  const results = await poll(cache?.revision ?? 0,sensors,async s => parseLiveCalls(await read(s), s),cache?.signal)
  const status: LiveStatus = { sensors:sensors.map(({id,name}) => ({id,name})), available:0, failed:[], limited:[] }
  const calls = new Map<string,LiveCall>()
  const failedIds:number[] = [], limitedIds:number[] = []
  results.forEach((result,i) => {
    const name = sensors[i]!.name
    if (result.status === 'rejected') { status.failed.push(name); failedIds.push(sensors[i]!.id); return }
    status.available++
    if (result.value.limited) { status.limited.push(name); limitedIds.push(sensors[i]!.id) }
    for (const row of result.value.rows) calls.set(row.id,row)
  })
  return { status, calls, failedIds:failedIds.length ? failedIds : undefined, limitedIds:limitedIds.length ? limitedIds : undefined }
}

export function callUpdate(current: CallSnapshot, before?: CallSnapshot): LiveUpdate | undefined {
  const rows: LiveCall[] = [], removed: string[] = []
  for (const row of current.calls.values()) {
    const old = before?.calls.get(row.id)
    // The browser advances elapsed time between state changes.
    if (!old || old.code !== row.code || old.connected !== row.connected || old.sensor !== row.sensor ||
      old.source !== row.source || old.destination !== row.destination || old.caller !== row.caller ||
      old.called !== row.called || old.proxies.join() !== row.proxies.join()) rows.push(row)
  }
  if (before) for (const id of before.calls.keys()) if (!current.calls.has(id)) removed.push(id)
  if (before && !rows.length && !removed.length && JSON.stringify(current.status) === JSON.stringify(before.status)) return
  // Resolve only changed addresses, once per frame. Never send the Manager reference.
  if (current.locate && rows.length) {
    const places = new Map<string,GeoPlace | undefined>()
    function place(ip:string) {
      if (!places.has(ip)) places.set(ip, isPublicIp(ip) ? current.locate?.(ip) : undefined)
      return places.get(ip)
    }
    for (const [i,row] of rows.entries()) {
      rows[i] = { ...row, sourcePlace:place(row.source), destinationPlace:place(row.destination) }
    }
  }
  return { channel:'calls.active', type:before ? 'delta' : 'snapshot', rows, removed, status:current.status }
}
