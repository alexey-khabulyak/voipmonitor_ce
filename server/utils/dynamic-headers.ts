import { sql, type Kysely } from 'kysely'
import { dynamicTable, isDynamicHeader } from '../../shared/cdrHeaders.ts'
import type { Schema } from './db'

type Rule = Record<string,unknown>
const nativeColumns = ['type','state','header_field','dynamic_table','dynamic_column','special_type','do_not_add_colon','delete_at']

// A slot may be reused by an external GUI. Do not expose it if two
// definitions (even deleted ones) point at the same underlying values.
export function nativeDynamicHeaders(rows: Rule[], allowed: Set<string>) {
  const entries = []
  for(let table=1;table<=10;table++) for (let slot=1;slot<=10;slot++) {
    const matches=rows.filter(r=>r.dynamic_table===table && r.dynamic_column===slot && r.type==='dynamic')
    const row=matches[0]
    if (!row || matches.length!==1 || row.special_type!=null || row.delete_at!=null ||
        (row.state!==null && row.state!=='active') || (row.do_not_add_colon!==null && row.do_not_add_colon!==0) ||
        typeof row.header_field!=='string') continue
    const name=row.header_field+'#'+(table===1?'':table+'.')+slot
    if (isDynamicHeader(name) && allowed.has(name.toLowerCase()))
      entries.push({name,active:true,column:'custom_header_'+slot})
  }
  return entries
}

// Use the journal's read-only connection. Publishing a rule does not grant
// access to its values. Both its SIP name and immutable slot must be allowed.
export async function dynamicHeaderColumns(db:Kysely<Schema>, config:string) {
  const allowed = new Set(config.toLowerCase().split(',').map(s=>s.trim()).filter(isDynamicHeader))
  if (!allowed.size) return []
  const tables=[...new Set([...allowed].map(dynamicTable))]
  return db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
    const schema = await sql<{tbl:string,col:string}>`select table_name as tbl,column_name as col
      from information_schema.columns where table_schema=database()
      and table_name in ('cdr_custom_headers',${sql.join(tables)})`.execute(trx)
    const columns=(name:string)=>new Set(schema.rows.filter(r=>r.tbl===name).map(r=>r.col.toLowerCase()))
    const fields=columns('cdr_custom_headers')
    if (!nativeColumns.every(field=>fields.has(field))) return []
    const native=await sql<Rule>`select ${sql.join(nativeColumns.map(field=>sql.ref(field)))}
      from cdr_custom_headers where type='dynamic' and dynamic_table between 1 and 10
      and dynamic_column between 1 and 10`.execute(trx)
    return nativeDynamicHeaders(native.rows,allowed).filter(item=>{
      const physical=columns(dynamicTable(item.name))
      return physical.has('cdr_id') && physical.has('calldate') && physical.has(item.column)
    })
  })
}
