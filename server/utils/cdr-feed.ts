import { sensorUtcColumn } from './sensor-clock.ts'
import { sql, type AbortableQueryOptions, type Kysely } from 'kysely'
import type { Schema } from './db.ts'
import type { Visibility } from '../../shared/visibility.ts'
import { createRevisionFeed, historyDigest, revisionStart } from './journal-feed.ts'
import { visibilityCondition } from './visibility.ts'
import { sqlDate } from './filters.ts'

type Checkpoint = { floor:string, ids:string[], start:string, checked:number }
const visibleCount=32
const overlap=128
const reconcileMs=60_000

// Use the PRIMARY (ID,calldate) range plus individual older IDs. A hidden
// insertion must not push an allowed call out of the visible revision.
export function recentCdrSql(scopes?:Visibility[], now = Date.now(), previous?:Checkpoint) {
  const window = scopes?.length ? sql`cdr.calldate >= ${revisionStart(now)} and` : sql``
  const older=previous?.ids.filter(id=>BigInt(id)<BigInt(previous.floor)) ?? []
  const retain=older.length ? sql`or cdr.ID in (${sql.join(older.map(id=>sql`cast(${id} as unsigned)`))})` : sql``
  const range=previous ? sql`(cdr.ID >= cast(${previous.floor} as unsigned) ${retain}) and` : sql``
  return sql<{ ID:string, calldate:string }>`select ID, calldate from cdr
    where ${window} ${range} ${visibilityCondition(scopes)} order by ID desc, calldate desc limit ${sql.lit(visibleCount)}`
}

export function createCdrVersion(getDb:()=>Kysely<Schema>) {
  const checkpoints=new Map<string,Checkpoint>()
  return async (scopes?:Visibility[], options?:AbortableQueryOptions) => {
    const db=getDb()
    const now=Date.now()
    const read=async (previous?:Checkpoint)=>(await recentCdrSql(scopes,now,previous).execute(db,options)).rows
    if(!scopes?.length) return JSON.stringify(await read())

    const key=historyDigest(JSON.stringify(scopes))
    const saved=checkpoints.get(key)
    const start=revisionStart(now)
    // Sample BEFORE reading the permitted rows. The next check starts at
    // this boundary even if more than one whole batch commits meanwhile.
    // The global boundary is never part of the revision sent to a client.
    const tail=await sql<{ID:string}>`select ID from cdr order by ID desc limit 1 offset ${sql.lit(overlap-1)}`
      .execute(db,options)
    const floor=String(tail.rows[0]?.ID ?? 0)
    const previous=saved && saved.start===start && now>=saved.checked && now-saved.checked<reconcileMs &&
      BigInt(floor)>=BigInt(saved.floor) ? saved : undefined
    let rows=await read(previous)
    // If a row disappeared from a full set, fill the gap from older history.
    // Also periodically reconcile delayed writes outside the overlap.
    const refill=previous?.ids.length===visibleCount && rows.length<visibleCount
    if(refill) rows=await read()
    // Concurrent HTTP and WebSocket reads can finish out of order.
    if(checkpoints.get(key)===saved) {
      checkpoints.delete(key)
      if(checkpoints.size>=256) checkpoints.delete(checkpoints.keys().next().value!)
      checkpoints.set(key,{floor,ids:rows.map(r=>String(r.ID)),start,checked:previous && !refill ? previous.checked : now})
    }
    return JSON.stringify(rows)
  }
}

export const cdrVersion=createCdrVersion(()=>database())
export const subscribeCdr = createRevisionFeed('cdr.history', cdrVersion)

// Already part of the filtered aggregate. A relative range can shrink without
// a single INSERT. Compute the next possible exit across distinct horizons.
export function cdrExpiry(periods: { hours?: number }[], now: number) {
  const hours = new Set(periods.flatMap(p => p.hours ? [p.hours] : []))
  const boundaries = [...hours].map(h => {
    const start = sqlDate(new Date(now - h * 3600000))
    const utc = sensorUtcColumn(sql`cdr.calldate`, new Date(now-h*3600000).toISOString().slice(0,19), new Date(now).toISOString().slice(0,19))
    return sql`coalesce(min(case when cdr.calldate >= ${start}
      then timestampdiff(second, '1970-01-01', ${utc}) + ${h * 3600 + 1} end), 999999999999)`
  })
  if (!boundaries.length) return sql<null>`null`
  const first = boundaries.length === 1 ? boundaries[0]! : sql`least(${sql.join(boundaries)})`
  return sql<number | null>`nullif(${first}, 999999999999)`
}
