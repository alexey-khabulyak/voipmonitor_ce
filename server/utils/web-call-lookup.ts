import { sensorZone,sensorSql } from './sensor-clock.ts'
import { sql, type RawBuilder } from 'kysely'
import type { CallIdField } from './cdr-extra.ts'

// Allow an index lookup even on case-insensitive, space-padded collations.
// Recheck in the connection charset so latin1 and UTF-8 compare identically.
export function webCallIdMatch(field:CallIdField, value:string) {
  const column = sql.ref(field)
  const exact = sql<boolean>`cast(cast(${column} as char) as binary) = cast(${value} as binary)`
  return /^[\x20-\x7e]+$/.test(value) ? sql<boolean>`${column} = ${value} and ${exact}` : exact
}

type Lookup = {
  callId?:string, calldate?:string, cidInterval?:number,
  startTime?:string, startTimeTo?:string
}

// Only a Call-ID lookup requires a matching cdr_next row. CDR IDs alone
// must still find archived calls without a companion row or a date hint.
export function webCallConditions(field:CallIdField, selector:Lookup, media=false) {
  const now=Date.now()
  const utc=sensorZone()==='UTC'
  const today=utc?sql`utc_date()`:sql`date(${sensorSql(now)})`
  const filters:RawBuilder<boolean>[] = []
  const { callId, calldate, cidInterval, startTime, startTimeTo } = selector
  if (callId) filters.push(webCallIdMatch(field,callId))
  for (const date of callId ? [sql`c.calldate`,sql`n.calldate`] : [sql`c.calldate`]) {
    if (startTime) filters.push(sql`${date} >= ${startTime}`)
    if (startTimeTo) filters.push(sql`${date} <= ${startTimeTo}`)
    if (cidInterval && !utc) filters.push(sql`${date} >= ${sensorSql(now-cidInterval*1000)}`,sql`${date} <= ${sensorSql(now)+'.999999'}`)
    else if (cidInterval) filters.push(sql`${date} >= timestampadd(second, ${-cidInterval}, utc_timestamp(6))`,
      sql`${date} <= utc_timestamp(6)`)
    if (calldate) {
      if (calldate.length === 10) filters.push(sql`${date} >= ${calldate+' 00:00:00'}`,
        sql`${date} <= ${calldate+' 23:59:59.999999'}`)
      else filters.push(sql`${date} = ${calldate}`)
    } else if (callId && media) {
      filters.push(sql`${date} >= ${today}`,sql`${date} < ${today} + interval 1 day`)
    }
  }
  return filters
}
