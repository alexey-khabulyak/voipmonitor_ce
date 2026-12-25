import { deletePrivilege } from './native-privileges.ts'
import { isDeepStrictEqual } from 'node:util'
import { createHash } from 'node:crypto'
import { createError } from 'h3'
import { sql, type Kysely } from 'kysely'
import type { Schema } from './db.ts'
import type { Identity } from '../../shared/access.ts'
import { templateBytes, templateListSchema, type SavedTemplate, type TemplateKind, type TemplateList } from '../../shared/accountTemplates.ts'
import { readCdrTemplate,readChartTemplate,encodeCdrTemplate,encodeChartTemplate,safeName,sameValues } from './native-template-codec.ts'

type Row={id:number,name:string,raw:string|null,personal:number|string|null}
type Change=TemplateList<SavedTemplate>
type Rights={create:boolean,edit:boolean,remove:boolean}
const readOnly={create:false,edit:false,remove:false}
function fail(statusCode:number):never { throw createError({statusCode,statusMessage:'Template unavailable'}) }

export function visibleTemplates(rows:Row[],kind:TemplateKind) {
  const keys=rows.map(row=>row.name?.trim().toLowerCase())
  const records:{id:number,item:SavedTemplate}[]=[]
  let skipped=0
  for(const [index,row] of rows.entries()) {
    if(Number(row.personal)!==1) continue
    const name=keys[index]
    const item=row.raw && name && keys.indexOf(name)===keys.lastIndexOf(name) ?
      (kind==='cdr'?readCdrTemplate:readChartTemplate)(row.name,row.raw) : null
    if(!item || !templateListSchema(kind,false).safeParse([item]).success) {skipped++;continue}
    records.push({id:row.id,item})
  }
  return {records,skipped}
}

// The WebUI list editor changes one row at a time. Never reconcile by
// deleting all rows and re-inserting, which would break original GUI IDs.
export function templateEdit(records:{id:number,item:SavedTemplate}[],next:SavedTemplate[],rights:Rights,kind:TemplateKind) {
  const equal=(a:SavedTemplate,b:SavedTemplate)=>a.name===b.name &&
    ('values' in a && 'values' in b ? sameValues(a.values,b.values) : isDeepStrictEqual(a,b))
  const first=records.findIndex(({item},i)=>!next[i] || !equal(item,next[i]!))
  const add=next.length===records.length+1
  if(add) {
    if(!rights.create || first!==-1) fail(403)
  } else {
    if(first<0 || kind!=='cdr') fail(403)
    if(next.length===records.length-1) {
      if(!rights.remove || records.slice(first+1).some(({item},i)=>!equal(item,next[first+i]!))) fail(403)
      return {id:records[first]!.id,remove:true} as const
    }
    if(!rights.edit || next.length!==records.length ||
       records.slice(first+1).some(({item},i)=>!equal(item,next[first+i+1]!))) fail(403)
  }
  const item=next[add?records.length:first]!
  if(!safeName(item.name)) fail(422)
  const existing=add?undefined:records[first]
  if(existing && 'values' in existing.item && 'values' in item && sameValues(existing.item.values,item.values))
    return {id:existing.id,name:item.name,remove:false} as const
  const raw='values' in item ? encodeCdrTemplate(item.values) : encodeChartTemplate(item)
  if(!raw) fail(422)
  return {id:existing?.id,name:item.name,raw,remove:false} as const
}

export async function nativeTemplates(db:Kysely<Schema>,user:Identity,kind:TemplateKind,change?:Change) {
  if(user.provider!=='voipmonitor' || !/^gui:[1-9]\d*$/.test(user.id) || user.pending || user.numberMask ||
     !user.grants.includes(kind==='cdr'?'calls':'charts') || (kind==='cdr' && user.nativeActions?.simpleCdr)) fail(403)
  const owner=Number(user.id.slice(4)), privateList=kind==='cdr'
  const subsystem=privateList?'cdr_filters':'cdr_charts'
  return db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
    const meta=await sql<{col:string,actions:string,storage_engine:string}>`select c.column_name col,c.privileges actions,t.engine as storage_engine
      from information_schema.columns c join information_schema.tables t using(table_schema,table_name)
      where c.table_schema=database() and c.table_name='custom_config'`.execute(trx)
    const has=(action:string,...keys:string[])=>keys.every(key=>meta.rows.some(row=>
      row.col===key && row.actions.split(',').includes(action)))
    if(!has('select','id','name','subsystem','config','user_id','user_id_custom_login','parameter','priv',
        'user_ids','user_ids_edit','group_ids','group_ids_edit')) {
      if(change) fail(403)
      return {revision:0,items:[],rights:readOnly,skipped:0}
    }
    const hide=(await sql`select 1 from information_schema.columns where table_schema=database() and table_name='users'
      and column_name='hide_user_configuration' and find_in_set('select',privileges)`.execute(trx)).rows.length>0
    const profile=(await sql<{hidden:number}>`select ${hide?sql`hide_user_configuration`:sql`1`} hidden
      from users where id=${owner} and username=${user.name} and coalesce(blocked,0)=0 ${change?sql`lock in share mode`:sql``}`.execute(trx)).rows[0]
    if(!profile) fail(403)
    const writable=profile.hidden===0 && meta.rows[0]?.storage_engine==='InnoDB'
    const remove=writable && privateList && !!(await sql`select 1 where ${deletePrivilege('custom_config')}`.execute(trx)).rows.length
    const rights={create:writable && has('insert','name','config','subsystem',...privateList?['user_id','priv']:[]),
      edit:writable && privateList && has('update','name','config'),remove}
    const scope=sql`subsystem=${subsystem} and ${privateList?sql`user_id=${owner}`:sql`user_id is null`}`
    const valid=sql`binary subsystem=${subsystem} and ${privateList?sql`priv=1`:sql`priv is null`}
      and parameter is null and user_id_custom_login is null and user_ids is null and user_ids_edit is null
      and group_ids is null and group_ids_edit is null`
    const read=async()=>{
      const {rows}=await sql<Row>`select id,name,(${valid}) personal,
          if((${valid}) and octet_length(config)<=8192,config,null) raw
        from custom_config where ${scope} order by id limit 501 ${change?sql`for update`:sql``}`.execute(trx)
      if(rows.length>500) fail(413)
      const revision=createHash('sha256').update(JSON.stringify([user.id,kind,rows])).digest().readUIntBE(0,6)
      const {records,skipped}=visibleTemplates(rows,kind)
      const items=records.map(r=>r.item)
      if(Buffer.byteLength(JSON.stringify(items))>templateBytes-1024) fail(413)
      return {records,output:{revision,items,rights,skipped}}
    }
    const {records,output}=await read()
    if(!change) return output
    if(output.revision!==change.revision) fail(409)
    const edit=templateEdit(records,change.items,rights,kind)
    if(!edit.remove) {
      const conflict=await sql`select id from custom_config where ${scope} and name=${edit.name}
        ${edit.id?sql`and id<>${edit.id}`:sql``} limit 1 for update`.execute(trx)
      if(conflict.rows.length) fail(409)
    }
    if(edit.remove) {
      await sql`delete from custom_config where ${scope} and ${valid} and id=${edit.id}`.execute(trx)
    } else if(edit.id) {
      await sql`update custom_config set name=${edit.name}${edit.raw?sql`, config=${edit.raw}`:sql``}
        where ${scope} and ${valid} and id=${edit.id}`.execute(trx)
    } else {
      await sql`insert into custom_config(subsystem,name,config${privateList?sql`,user_id,priv`:sql``})
        values(${subsystem},${edit.name},${edit.raw}${privateList?sql`,${owner},1`:sql``})`.execute(trx)
    }
    const after=await read()
    if(after.output.items.length!==change.items.length || after.output.items.some((item,i)=>item.name!==change.items[i]?.name)) fail(409)
    return after.output
  })
}
