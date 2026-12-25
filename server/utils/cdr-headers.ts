import { createError } from 'h3'
import { sql, type Kysely, type RawBuilder } from 'kysely'
import type { Permission } from '../../shared/access.ts'
import { dynamicTable, isDynamicHeader, splitHeaderRule } from '../../shared/cdrHeaders.ts'
import { cdrHeaderColumns, labelPattern, sensitivePattern } from './cdr-extra.ts'
import { regexMatch } from './rule-sql.ts'
import { dynamicHeaderColumns } from './dynamic-headers.ts'
import type { Schema } from './db'

export async function headerCatalog(db:Kysely<Schema>, config:string, dynamic = '') {
  try { return [...await cdrHeaderColumns(db,config), ...await dynamicHeaderColumns(db,dynamic)] }
  catch { throw createError({ statusCode:503, statusMessage:'Header catalog unavailable' }) }
}

type ReadCatalog = (dynamic:boolean) => ReturnType<typeof headerCatalog>

async function allowedHeaders(requested:string[], grants:Permission[], read:ReadCatalog) {
  if (!grants.includes('calls') || !grants.includes('details') || !grants.includes('directories'))
    throw createError({ statusCode:403 })
  const available = new Map((await read(requested.some(isDynamicHeader))).map(item => [item.name.toLowerCase(),item]))
  if (requested.some(name => !available.has(name)))
    throw createError({ statusCode:422, statusMessage:'Header unavailable' })
  return requested.map(name=>available.get(name)!)
}

export async function resolveHeaderColumns(filters:{ headerRule?:string }[], grants:Permission[], read:ReadCatalog) {
  const requested = filters.flatMap(f => f.headerRule ? [splitHeaderRule(f.headerRule).name.toLowerCase()] : [])
  if (!requested.length) return
  const headers = await allowedHeaders(requested,grants,read)
  return new Map(headers.map(({name,column})=>[name.toLowerCase(),column]))
}

// Use catalog names as result keys. A scalar lookup keeps paging stable even when
// the optional dynamic table has no matching row for this leg and date.
export async function webHeaderFields(names:string[] | undefined, grants:Permission[], read:ReadCatalog) {
  if (!names?.length) return []
  const headers = await allowedHeaders(names.map(name=>name.toLowerCase()),grants,read)
  return headers.map(({name,column})=>{
    const value = isDynamicHeader(name)
      ? sql`(select ${visibleHeaderValue(sql.ref('dh.'+column))} from ${sql.table(dynamicTable(name))} dh
          where dh.cdr_ID=c.ID and dh.calldate=c.calldate limit 1)`
      : visibleHeaderValue(sql.ref('n.'+column))
    return value.as(name)
  })
}

// The predicate must not make hidden values in the details panel searchable.
export function visibleHeaderValue(field:RawBuilder<unknown>) {
  return sql`case when char_length(${field}) <= 255
    and ${regexMatch(field, labelPattern, true)}
    and not ${regexMatch(field, '[\r\n]', true)}
    and not ${regexMatch(field, sensitivePattern)} then nullif(trim(${field}), '') end`
}
