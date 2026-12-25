import { sql } from 'kysely'
import type { NumberMask } from '../../shared/visibility.ts'

// Project the same columns for the journal, deep links and streamed CSV.
// Do not fetch any free text that could repeat either subscriber number.
export function subscriberColumn(side: 'caller' | 'called', mask?: NumberMask) {
  const value = sql.ref<string | null>('cdr.' + side)
  if (!mask) return value.as(side)
  const suffix = mask === 'last2' ? 2 : 4
  // Leave at least two digits hidden. SIP names, service codes and short
  // numbers have no visible suffix. Keep missing values distinct.
  const partial = mask === 'hidden' ? sql`` : sql`when cast(${value} as char) regexp '^[+]?[0-9]+$'
    and char_length(replace(${value}, '+', '')) >= 4
    then concat('****', substr(${value}, -least(${suffix}, char_length(replace(${value}, '+', '')) - 2)))`
  return sql<string | null>`case when ${value} is null or char_length(${value}) = 0 then null
    ${partial} else '****' end`.as(side)
}

export function cdrText(column: string, mask?: NumberMask) {
  return mask ? sql<string | null>`null` : sql.ref<string | null>(column)
}
