import { sql, type Kysely } from 'kysely'
import type { Schema } from './db.ts'

export function nativeAttemptLimit(profile:unknown,global:unknown) {
  const valid=(n:unknown)=>n===null || (typeof n==='number' && Number.isInteger(n) && n>=0 && n<=100)
  if (!valid(profile) || !valid(global)) return null
  return Number(profile || global || 0)
}

// Never accept a profile if the configured lock could only be enforced in memory.
export async function nativeLockWritable(trx:Kysely<Schema>) {
  const meta=await sql<{source:string,col:string,actions:string}>`select c.table_name as source,
    c.column_name as col,c.privileges as actions from information_schema.columns c
    join information_schema.tables t on t.table_schema=c.table_schema and t.table_name=c.table_name
    where c.table_schema=database() and t.engine='InnoDB' and (
      (c.table_name='users' and c.column_name in ('blocked','blocked_reason')) or
      (c.table_name='users_history' and c.column_name in
        ('user_id','time','type','addr','user_agent','bad_login_reason','repeat_counter','reason'))
    )`.execute(trx)
  const can=(table:string,action:string,columns:string[])=>columns.every(col=>meta.rows.some(row=>
    row.source===table && row.col===col && row.actions.split(',').includes(action)))
  return can('users','update',['blocked','blocked_reason']) &&
    can('users_history','select',['user_id','time','type','bad_login_reason','repeat_counter']) &&
    can('users_history','insert',['user_id','time','type','addr','user_agent','bad_login_reason','reason']) &&
    can('users_history','update',['repeat_counter'])
}

// The caller holds the user's row lock until the decision and history commit together.
export async function recordNativeLogin(trx:Kysely<Schema>,id:number,limit:number,
  outcome:'ok'|'bad_password'|'blocked_account'|'blocked_address'|'bad_2facode',client:{ip:string,agent:string,relogin?:boolean},
  firstTime?:string,repeat=true) {
  const valid=outcome==='ok'
  const {ip,agent,relogin}=client
  const type=valid ? (relogin?'relogin':'login') : (relogin?'bad_relogin':'bad_login')
  const reason=valid?'none':outcome
  const time=firstTime ? sql`${firstTime}` : sql`utc_timestamp()`
  const duplicate=repeat ? sql`on duplicate key update repeat_counter=coalesce(repeat_counter,1)+1` : sql``
  try {
    await sql`insert into users_history(user_id,time,type,addr,user_agent,bad_login_reason)
      values(${id},${time},${type},${ip},${agent.slice(0,1024)},${reason}) ${duplicate}`.execute(trx)
  } catch(error) {
    // INSERT-only accounts cannot increment a same-second duplicate. A first
    // login or a lockout counter must always commit its own history change.
    if(repeat || firstTime || limit || (error as {code?:string})?.code!=='ER_DUP_ENTRY') throw error
  }
  if (!limit || outcome!=='bad_password') return false

  // GUI includes errors timestamped in the same second as a reset.
  const result=await sql<{repeat_counter:number|null}>`select repeat_counter from users_history
    where user_id=${id} and type in ('bad_login','bad_relogin') and bad_login_reason='bad_password'
    and time>=coalesce((select max(time) from users_history where user_id=${id}
      and type in ('login','relogin','unblock')),'1000-01-01')
    order by time desc limit ${limit}`.execute(trx)
  const failures=result.rows.reduce((sum,row)=>sum+Math.max(1,Number(row.repeat_counter)),0)
  if (failures<limit) return false
  const message='Attempt to login with bad password ('+limit+'x).'
  const changed=await sql`update users set blocked=1,blocked_reason=${message}
    where id=${id} and coalesce(blocked,0)=0`.execute(trx)
  if (changed.numAffectedRows!==BigInt(1)) throw new Error('Native login policy update failed')
  await sql`insert into users_history(user_id,time,type,addr,user_agent,bad_login_reason,reason)
    values(${id},utc_timestamp(),'block',${ip},${agent.slice(0,1024)},'bad_password',${message})
    on duplicate key update repeat_counter=coalesce(repeat_counter,1)+1`.execute(trx)
  return true
}
