import { sensorMs,sensorSql } from './sensor-clock.ts'
import type { RegistrationSip } from '../../shared/registrations.ts'
import { maskedNumber } from './number-mask.ts'
import { validVlanId, type NumberMask } from '../../shared/visibility.ts'

// Keep the Manager tag for filtering without adding it to the public journal.
export const registrationVlan=Symbol('registration-vlan')

export interface Registration {
  [registrationVlan]?:number
  sip?: RegistrationSip
  capture?: { fname: string, spool: number }
  sensor?: string
  sensorId?: number
  id: string
  time: string
  username: string
  number: string
  domain: string
  source: string
  registrar: string
  agent: string
  expires: number | null
  expiresAt?: number | null
  state: number
  counter: number | null
}

// Share one projection between Manager, SQL history and the WebSocket revision.
// Never alter the cached Manager rows, which are also used by other sessions.
export function maskedRegistration(row: Registration, mask: NumberMask): Registration {
  const { id, time, sensorId, sensor, source, registrar, expires, expiresAt, state, counter } = row
  return { id, time, sensorId, sensor, source, registrar, expires, expiresAt, state, counter,
    number: maskedNumber(row.number, mask), username:'', domain:'', agent:'' }
}

// register_state also encodes a successful removal as OK with a zero lifetime.
export function registrationState(state: number, expires: number | null) {
  return state === 1 && expires === 0 ? 6 : state
}

function instant(value: string) {
  if (/^\d{10}$/.test(value)) return Number(value) * 1000
  if (!/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?$/.test(value)) return null
  const ms = sensorMs(value)
  return Number.isFinite(ms) ? ms : null
}

export function remainingSeconds(expiresAt: number | null | undefined, updated: number) {
  return expiresAt == null ? null : Math.max(0, Math.ceil((expiresAt - updated) / 1000))
}

function ip(value: string) {
  if (!/^\d+$/.test(value)) return value
  const n = Number(value)
  return [24, 16, 8, 0].map(shift => (n >>> shift) & 255).join('.')
}

function address(host: string, port: string) {
  return host && Number(port) ? ip(host) + ':' + port : ip(host)
}

export function parseRegistrations(raw: string): Registration[] {
  const table: unknown = JSON.parse(raw)
  if (!Array.isArray(table)) throw new Error('Invalid listregisters reply')
  const result = registrationTable()
  for (const values of table) result.add(values)
  return result.finish()
}

function registrationTable() {
  let header:string[] | undefined
  const rows:Registration[] = []
  function add(values:unknown) {
    if (!Array.isArray(values)) throw new Error('Invalid registration row')
    if (!header) {
      if (!values.includes('calldate')) throw new Error('Invalid listregisters reply')
      header = values
      return
    }
    // Manager API inserts a one-cell summary before the first registration.
    if (values[0]?.total != null) return
    const get = (field: string) => String(values[header!.indexOf(field)] ?? '')
    const time = get('calldate')
    const started = instant(time)
    const expires = /^\d+$/.test(get('expires')) ? Number(get('expires')) : null
    const state = registrationState(Number(get('state')), expires)
    if (state !== 1 && state !== 3) return
    const expiresAt = instant(get('expires_at')) ??
      (started != null && expires ? started + expires * 1000 : null)
    const vlan=values[header.indexOf('vlan')]
    rows.push({
      ...(validVlanId(vlan)?{[registrationVlan]:Number(vlan)}:{}),
      id: get('ID'),
      capture: { fname:get('fname'), spool:Number(get('spool_index')) },
      time: /^\d{10}$/.test(time) ? sensorSql(Number(time)*1000) : time,
      username: get('digestusername'), number: get('to_num') || get('from_num'),
      sip: {
        fromNumber: get('from_num'), fromDomain: get('from_domain'), fromName: get('from_name'),
        toNumber: get('to_num'), contactNumber: get('contact_num'), contactDomain: get('contact_domain'),
        realm: get('digestrealm'),
      },
      domain: get('to_domain'), agent: get('ua'),
      source: address(get('sipcallerip'),get('sipcallerport')),
      registrar: address(get('sipcalledip'),get('sipcalledport')),
      state, expires, expiresAt,
      counter: null
    })
  }
  function finish() {
    if (!header) throw new Error('Missing listregisters header')
    return rows
  }
  return { add, finish }
}

// Manager emits one JSON array of arrays without line delimiters. Frame
// complete rows, leaving string escapes and column values to JSON.parse.
export async function readRegistrations(input:AsyncIterable<Buffer>) {
  const decoder = new TextDecoder()
  const table = registrationTable()
  let state:'start'|'row'|'separator'|'end' = 'start'
  let partial = '', depth = 0, quoted = false, escaped = false, count = 0
  function consume(chunk:string) {
    let start = 0
    for (let i=0; i<chunk.length; i++) {
      const ch = chunk[i]!
      if (!depth) {
        if (' \r\n\t'.includes(ch)) continue
        if (state === 'start' && ch === '[') state = 'row'
        else if (state === 'separator' && ch === ',') state = 'row'
        else if (state === 'separator' && ch === ']') state = 'end'
        else if (state === 'row' && ch === '[') { start = i; depth = 1 }
        else throw new Error('Invalid listregisters framing')
      } else if (escaped) escaped = false
      else if (quoted && ch === '\\') escaped = true
      else if (ch === '"') quoted = !quoted
      else if (!quoted && ch === '[') depth++
      else if (!quoted && ch === ']' && --depth === 0) {
        if (++count > 100002) throw new Error('Too many registration rows')
        table.add(JSON.parse(partial + chunk.slice(start,i+1)))
        partial = ''
        state = 'separator'
      }
    }
    if (depth) partial += chunk.slice(start)
    if (partial.length > 256*1024) throw new Error('Oversized registration row')
  }
  for await (const chunk of input) consume(decoder.decode(chunk,{stream:true}))
  consume(decoder.decode())
  if (String(state) !== 'end') throw new Error('Incomplete listregisters')
  return table.finish()
}
