import { sql } from 'kysely'
import { deletePrivilege } from './native-privileges.ts'
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { callIdentity, type CallKey } from '../../shared/cdrLinks.ts'

export async function canDeleteCdr() {
  if(useRuntimeConfig().dbUser.toLowerCase()==='root') return false
  try {
    const {rows}=await sql<{name:string,engine:string,col:string,allowed:number}>`
      select c.table_name name,t.engine engine,lower(c.column_name) col,${deletePrivilege()} allowed
      from information_schema.columns c join information_schema.tables t using(table_schema,table_name)
      where c.table_schema=database() and (c.table_name='cdr' or left(c.table_name,4)='cdr_')
        and lower(c.column_name) in ('id','cdr_id','calldate')`.execute(database())
    const writable=new Set(rows.filter(r=>Number(r.allowed)===1).map(r=>r.name))
    return writable.has('cdr') && cdrChildren(rows).every(name=>writable.has(name))
  } catch { return false }
}

const child=/^cdr_(?:next(?:_branches|_[1-9]\d*)?|proxy|rtp(?:_energylevels)?|dtmf|sipresp|siphistory|tar_part|country_code|sdp|text_data|conference|txt|flags|audio_transcribe)$/
export function cdrChildren(columns:{name:string,engine:string,col:string}[]) {
  const tables=new Map<string,Set<string>>()
  for(const {name,engine,col} of columns) {
    // GUI notes have no calldate. Never delete them by ID alone.
    if(name==='cdr_note' && engine==='InnoDB') continue
    if(name!=='cdr' && !child.test(name) && col!=='cdr_id') continue
    if(engine!=='InnoDB' || (name!=='cdr' && !child.test(name))) throw Error('Unsupported CDR schema')
    if(!tables.has(name)) tables.set(name,new Set())
    tables.get(name)!.add(col)
  }
  if(!tables.has('cdr') || !tables.has('cdr_next')) throw Error('Missing CDR tables')
  for(const [name,cols] of tables)
    if(!cols.has('calldate') || !cols.has(name==='cdr'?'id':'cdr_id')) throw Error('Incomplete CDR key')
  tables.delete('cdr')
  return Array.from(tables.keys()).sort()
}

export async function removeCdr(conn:PoolConnection, keys:CallKey[]) {
  if(!keys.length || new Set(keys.map(callIdentity)).size!==keys.length) return false
  await conn.beginTransaction()
  try {
    const [schema]=await conn.query<RowDataPacket[]>(`select c.table_name as name,t.engine as engine,lower(c.column_name) as col
      from information_schema.columns c join information_schema.tables t using(table_schema,table_name)
      where c.table_schema=database() and (c.table_name='cdr' or left(c.table_name,4)='cdr_')
      and lower(c.column_name) in ('id','cdr_id','calldate')`)
    const children=cdrChildren(schema.map(r=>({name:r.name,engine:r.engine,col:r.col})))
    for(let i=0;i<keys.length;i+=100) {
      const batch=keys.slice(i,i+100), params=batch.flatMap(k=>[k.ID,k.calldate])
      const pairs=batch.map(()=>'(cast(? as unsigned),?)').join(',')
      const where='(ID,calldate) in ('+pairs+')'
      const [locked]=await conn.execute<RowDataPacket[]>('select ID from cdr where '+where+' for update',params)
      if(locked.length!==batch.length) {
        await conn.rollback()
        return false
      }
      if(schema.some(row=>row.name==='cdr_note')) {
        const ids=batch.map(k=>k.ID)
        const [notes]=await conn.execute<RowDataPacket[]>(
          'select 1 from cdr_note where cdr_id in ('+ids.map(()=>'cast(? as unsigned)').join(',')+') limit 1',ids)
        if(notes.length) {
          await conn.rollback()
          return false
        }
      }
      for(const table of children)
        await conn.execute('delete from '+table+' where (cdr_ID,calldate) in ('+pairs+')',params)
      const [deleted]=await conn.execute<ResultSetHeader>('delete from cdr where '+where,params)
      if(deleted.affectedRows!==batch.length) throw Error('CDR conflict')
    }
    await conn.commit()
    return true
  } catch(error) {
    await conn.rollback()
    throw error
  }
}
