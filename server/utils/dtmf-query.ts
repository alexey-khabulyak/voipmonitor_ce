import { sql, type Kysely } from 'kysely'
import type { Schema } from './db'
import type { Visibility } from '../../shared/visibility.ts'
import { visibilityCondition } from './visibility.ts'

// Opening a call only loads offsets. Only the explicit reveal request selects symbols.
export function dtmfTimes(db: Kysely<Schema>, id: string, date: string) {
  return db.selectFrom('cdr')
    .innerJoin('cdr_dtmf as d', join => join.onRef('d.cdr_ID', '=', 'cdr.ID').onRef('d.calldate', '=', 'cdr.calldate'))
    .where('cdr.ID', '=', sql<string>`cast(${id} as unsigned)`)
    .where('cdr.calldate', '=', date)
    .select('d.firsttime')
    .orderBy('d.firsttime')
}

export function dtmfDigits(db: Kysely<Schema>, id: string, date: string, scopes?: Visibility[]) {
  return dtmfTimes(db, id, date).where(visibilityCondition(scopes)).select('d.dtmf')
}

export function dtmfEvent(row: { firsttime: number | null, dtmf: string | null }) {
  const digit = row.dtmf?.toUpperCase()
  return { offset: row.firsttime, digit: digit && /^[0-9A-D*#]$/.test(digit) ? digit : null }
}
