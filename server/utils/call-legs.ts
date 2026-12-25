import type { CallIdField } from './cdr-extra.ts'
import { sql } from 'kysely'
import type { NumberMask } from '../../shared/visibility.ts'
import type { Schema } from './db.ts'
import { maskedNumber } from './number-mask.ts'

interface Identity {
  caller: string | null
  called: string | null
  source: string | null
  destination: string | null
}

type LegRow = Identity & Pick<Schema['cdr'], 'ID' | 'calldate' | 'duration' | 'lastSIPresponseNum'> & {
  callId: string | null
  reason: 'callId' | 'header' | 'original' | 'caller' | 'called' | 'numbers'
}

// Match on original values. Only project the visible fields after matching, never
// spread a database row into the response (it may contain correlation headers).
export function publicLeg(row: LegRow, mask?: NumberMask) {
  const { ID, calldate, duration, lastSIPresponseNum, reason, caller, called } = row
  return {
    ID, calldate, duration, lastSIPresponseNum, reason,
    caller: mask ? (caller ? maskedNumber(caller, mask) : null) : caller,
    called: mask ? (called ? maskedNumber(called, mask) : null) : called,
    ...(!mask && { callId: row.callId, source: row.source, destination: row.destination }),
  }
}

function digits(value: string | null) {
  const clean = value?.replace(/[ ().-]/g, '') ?? ''
  return /^\+?\d+$/.test(clean) ? clean.replace(/^\+/, '') : ''
}

// Short extensions need a full match. Only use a suffix for longer numbers.
function sameNumber(left: string | null, right: string | null) {
  const a = digits(left), b = digits(right)
  return a !== '' && a.slice(-6) === b.slice(-6)
}

export function legCandidate(a: Identity, b: Identity) {
  const caller = sameNumber(a.caller, b.caller)
  const called = sameNumber(a.called, b.called)
  if (caller && called) return 'numbers'
  // A B2BUA can rewrite one party between the incoming and outgoing INVITEs.
  const hop = (a.destination && a.destination === b.source) || (a.source && a.source === b.destination)
  if (hop && caller) return 'caller'
  if (hop && called) return 'called'
  return null
}

export function legIdentifier(value: string | null) {
  return value && !/^(?:0+|-|none|null|unknown|anonymous|n\/a)?$/i.test(value.trim()) ? value : null
}

// Keep the raw columns indexable. The coarse comparison may fold case and
// spaces; verify candidates in the connection charset before accepting them.
export function exactLegMatch(current: { callId: string | null, header: string | null }, idField:CallIdField = 'n.fbasename') {
  const callId = legIdentifier(current.callId)
  const header = legIdentifier(current.header)
  const values = [...new Set([callId, header].filter((v): v is string => v !== null))]
  if (!values.length) return null

  const field = sql.ref(idField)
  const otherId = sql`cast(cast(${field} as char) as binary)`
  const otherHeader = sql`cast(cast(n.match_header as char) as binary)`
  const exact = sql.join(values.map(value => sql`cast(${value} as binary)`))
  return {
    condition: sql<boolean>`((${field} in (${sql.join(values)}) and ${otherId} in (${exact}))
      or (n.match_header in (${sql.join(values)}) and ${otherHeader} in (${exact})))`,
    reason: sql<'callId' | 'header' | 'original'>`case
      when ${otherId} = cast(${callId} as binary) then 'callId'
      when ${otherHeader} = cast(${header} as binary) then 'header'
      else 'original' end`.as('reason'),
  }
}
