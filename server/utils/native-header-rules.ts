import { sql, type Kysely, type RawBuilder } from 'kysely'
import { headerFormula, headerSources, parseHeaders, type HeaderRow, type HeaderCatalog, type HeaderSource } from '../../shared/nativeHeaderRules.ts'
import type { Schema } from './db.ts'

type Definition={id:number,type:string,state:string|null,header_field:string|null,name:string|null,
  dynamic_table:number|null,dynamic_column:number|null,special_type:string|null,delete_at:unknown}
type Column={source:string,col:string,dataType:string}
const required=['id','type','state','header_field','name','dynamic_table','dynamic_column','special_type','delete_at']

// Only derive identifiers from the stock mapping, never from a profile's JSON.
export function headerMapping(kind:HeaderSource,key:string) {
  const match=/^custom_header_([1-9]\d{0,3})_([1-9]|10)$/.exec(key)
  if(match) return {table:kind+'_next_'+match[1],column:'custom_header_'+match[2]}
  if(/^custom_header__[A-Za-z0-9_-]+$/.test(key) && key.length<=64)
    return {table:kind==='cdr'?'cdr_next':'message',column:key}
}

export function headerFields(kind:HeaderSource,rows:Definition[],columns:Column[]) {
  const fields:HeaderCatalog[HeaderSource]=[]
  const keys=rows.map(row=>row.type==='dynamic'?'custom_header_'+row.dynamic_table+'_'+row.dynamic_column:
    row.type==='fixed' && row.header_field?'custom_header__'+row.header_field:'')
  for(const [index,row] of rows.entries()) {
    const key=keys[index]!
    const link=headerMapping(kind,key)
    if(!link || !row.header_field || row.special_type!=null || row.delete_at!=null ||
      (row.state!==null && row.state!=='active') ||
      keys.some((other,i)=>i!==index && key.toLowerCase()===other.toLowerCase())) continue
    const cols=columns.filter(c=>c.source===link.table)
    if(!cols.some(c=>c.col===link.column && ['varchar','text','mediumtext'].includes(c.dataType))) continue
    if(link.table!=='message' && ![kind+'_id','calldate'].every(k=>cols.some(c=>c.col.toLowerCase()===k))) continue
    fields.push({key,id:row.id,field:row.header_field,name:row.name||row.header_field})
  }
  return fields
}

export async function nativeHeaderCatalog(db:Kysely<Schema>,lock=false) {
  const catalog:HeaderCatalog={cdr:[],message:[]}
  const columns=(await sql<Column>`select table_name as source,column_name as col,data_type as dataType
    from information_schema.columns where table_schema=database() and find_in_set('select',privileges) and
      (table_name in ('cdr_custom_headers','message_custom_headers') or
       ((table_name in ('cdr_next','message') or table_name regexp '^(cdr|message)_next_[1-9][0-9]{0,3}$')
       and (column_name in ('cdr_ID','message_ID','calldate') or left(column_name,14)='custom_header_')))`.execute(db)).rows
  for(const kind of headerSources) {
    const table=kind+'_custom_headers'
    if(!required.every(k=>columns.some(c=>c.source===table && c.col===k))) continue
    const rows=(await sql<Definition>`select ${sql.join(required.map(k=>sql.ref(k)))} from ${sql.table(table)}
      order by id limit 501 ${lock?sql`lock in share mode`:sql``}`.execute(db)).rows
    if(rows.length<=500) catalog[kind]=headerFields(kind,rows,columns)
  }
  return catalog
}

export function readHeaderRules(row:Record<string,unknown>,catalog?:HeaderCatalog) {
  const cdr=parseHeaders(row.custom_headers_cdr,catalog?.cdr??[])
  const message=parseHeaders(row.custom_headers_message,catalog?.message??[])
  if(!cdr || !message) return null
  return {cdr,message}
}

export function headerCondition(table:'cdr'|'c'|'message',rows:HeaderRow[]) {
  const kind=table==='message'?'message':'cdr'
  return headerFormula<RawBuilder<unknown>>(rows,({key,pattern})=>{
    const ref=headerMapping(kind,key)
    if(!ref) throw Error('Unsupported header column')
    if(ref.table==='message') return sql`${sql.ref('message.'+ref.column)} like ${pattern}`
    return sql`exists (select 1 from ${sql.table(ref.table)} h_scope
      where ${sql.ref('h_scope.'+kind+'_ID')}=${sql.ref(table+'.ID')}
      and h_scope.calldate=${sql.ref(table+'.calldate')}
      and ${sql.ref('h_scope.'+ref.column)} like ${pattern})`
  },(items,op)=>sql`(${sql.join(items,op==='and'?sql` and `:sql` or `)})`)
}
