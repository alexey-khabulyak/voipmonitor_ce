import { createError, isError } from 'h3'
import { sql, type Kysely } from 'kysely'
import { directoryCsvColumns, directoryTable, type DirectoryCsvKind } from '../../shared/nativeDirectoryCsv.ts'
import { unrestrictedAccount, type ServerIdentity } from './unrestricted.ts'
import type { Schema } from './db.ts'

type Cell = string|number|null
type Row = {id:number} & Record<string,Cell>
const maxBytes=4*1024*1024

function fail(statusCode:number):never {
  throw createError({statusCode,statusMessage:'Directory export unavailable'})
}

function csvCell(value:Cell) {
  let text=String(value??'')
  // The GUI wraps signed integers for Excel. Never interpolate arbitrary text.
  if (/^[+-][0-9]+$/.test(text)) return '="'+text+'"'
  if (/^\+[0-9]+%$/.test(text)) return text
  if (typeof value==='string' && /^[\s\p{Cc}\p{Cf}]*[=+@\-＝＋＠－]/u.test(text)) text="'"+text
  return /[;"\r\n]/.test(text) ? '"'+text.replaceAll('"','""')+'"' : text
}

export function nativeCsvText(kind:DirectoryCsvKind,rows:Row[]) {
  const columns=directoryCsvColumns[kind]
  const lines=rows.map(row=>columns.map(field=>{
    return csvCell(row[field]??null)
  }).join(';'))
  return ['sep=;',columns.join(';'),'',...lines].join('\n')
}

export async function nativeDirectoryCsv(db:Kysely<Schema>, actor:ServerIdentity, kind:DirectoryCsvKind, ids:number[]) {
  if (actor.provider!=='voipmonitor' || !unrestrictedAccount(actor) || actor.pending ||
      !(kind==='hostname' ? actor.grants.includes('aliases') : actor.nativeActions?.codebooks?.includes(kind))) fail(403)
  if (ids.length>(kind==='hostname'?1000:500)) fail(413)
  try {
    return await db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
      const table=sql.table(directoryTable(kind))
      const selected=sql`where id in (${sql.join(ids)})`
      let rows:Row[]
      if (kind==='hostname') {
        // Keep the GUI keys, not sensors.id_sensor. GROUP_CONCAT could silently
        // truncate a multi-sensor binding on a default MySQL installation.
        rows=(await sql<Row>`select id,name,inet_ntoa(ip) as ip,mask,port,color from hostname ${selected} order by id`.execute(trx)).rows
        const sensorKey=actor.stockSensorKey?sql`s.id_sensor`:sql`s.id`
        const bindings=await sql<{host:number,keyId:number|null,sensor:number|null}>`select h.hostname_id as host,
          h.sensor_id as keyId,${sensorKey} as sensor
          from hostname_sensors h left join sensors s on ${sensorKey}=h.sensor_id
          where h.hostname_id in (${sql.join(ids)}) order by h.hostname_id,h.sensor_id is null,h.sensor_id limit 1001`.execute(trx)
        if (bindings.rows.length>1000) fail(413)
        const links=new Map<number,number[]>()
        for (const {host,keyId,sensor} of bindings.rows) {
          if (keyId!==null && (sensor===null || sensor<1)) fail(409)
          const keys=links.get(host)??[]
          keys.push(keyId??-2)
          links.set(host,keys)
        }
        for (const row of rows) row.sensors_id=links.get(row.id)?.join(',')??null
      } else {
        // Fetch the complete native values even for read-only, long records.
        const size=await sql<{bytes:number}>`select sum(octet_length(descr)+octet_length(${sql.ref(kind)})+
          coalesce(octet_length(note),0)) as bytes from ${table} ${selected}`.execute(trx)
        if (Number(size.rows[0]?.bytes)>maxBytes) fail(413)
        const fields=directoryCsvColumns[kind].map(field=>sql.ref(field))
        rows=(await sql<Row>`select ${sql.join(fields)} from ${table} ${selected} order by id`.execute(trx)).rows
      }
      if (rows.length!==ids.length) fail(409)
      const content=nativeCsvText(kind,rows)
      if (Buffer.byteLength(content)>maxBytes) fail(413)
      return content
    })
  } catch (error) {
    if (isError(error)) throw error
    fail(503)
  }
}
