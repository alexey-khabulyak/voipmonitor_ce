import { createError } from 'h3'
import { sql, type Kysely } from 'kysely'
import type { Schema } from './db.ts'
import { validNativeReason } from '../../shared/nativeAudit.ts'
import type { ServerIdentity } from './unrestricted.ts'

type Activity =
  | {activity:91|92|93|94|98|101|102|103}
  | {activity:105,id:string}
  | {activity:1|2|3|4|95|96, id:string, call:{calldate:string,caller?:string|null,called?:string|null}, reason?:string}
  | {activity:11,filterData:string|null,reason?:string}
  | {activity:5, ids:string[], format:'pcap'|'wav', reason?:string}

// These strings are stored by GUI 2026.9.2.901 independently of the UI locale.
function automaticReason(user:ServerIdentity,entry:Activity) {
  const who='User '+(user.nativeAuditName || user.name)
  if(entry.activity===11) return who+' has set the cdr filter'
  if(entry.activity===5) return who+' has used batch download - file format: '+entry.format
  if(!('call' in entry)) return null
  const verbs={
    1:'downloaded audio from call', 2:'downloaded pcap from call',
    3:'listened to call', 4:'looked at the fax from call',
    95:'downloaded audio from call',96:'downloaded pcap from call',
  }
  const {calldate,caller,called}=entry.call
  return who+' '+verbs[entry.activity]+': '+calldate+' : '+(caller??'')+' -> '+(called??'')
}

// audit_log is utf8mb3 on the reference installation. Never silently replace
// characters, trim a reason to fit MySQL, or accept a blank manual reason.
export function nativeReason(encoded?:string) {
  let value=''
  try { value=decodeURIComponent(encoded??'').trim() } catch { /* invalid below */ }
  if(!value || !validNativeReason(value))
    throw createError({statusCode:400,statusMessage:'Invalid audit reason'})
  return value
}

export async function recordNativeActivity(db:Kysely<Schema>,user:ServerIdentity,entry:Activity) {
  if(user.provider!=='voipmonitor' || user.nativeActions?.auditMode===0) return
  const mode=user.nativeActions?.auditMode
  if((mode!==1 && mode!==2) || user.pending || !/^gui:[1-9]\d*$/.test(user.id)) throw createError({statusCode:403})
  const ids='ids' in entry ? entry.ids : 'id' in entry ? [entry.id] : []
  const reason=mode===2 ? automaticReason(user,entry) :
    entry.activity===11 ? entry.reason || null :
    'call' in entry || 'ids' in entry ? nativeReason(entry.reason) : null
  const actor=Number(user.id.slice(4))
  const single=ids.length===1 ? ids[0]! : null
  const insert=sql`insert into audit_log (at,uid,user_name,activity,reason,cdr_id)
    values (utc_timestamp(),${actor},${user.name},${entry.activity},${reason},${single})`
  try {
    if(entry.activity===11 && entry.filterData) {
      await sql`insert into audit_log (at,uid,user_name,activity,reason,filter_data)
        values (utc_timestamp(),${actor},${user.name},11,${reason},${entry.filterData})`.execute(db)
      return
    }
    if(ids.length<2) { await insert.execute(db); return }
    await db.transaction().execute(async trx=>{
      const result=await insert.execute(trx)
      if(!result.insertId) throw Error()
      const rows=ids.map(id=>sql`(${String(result.insertId)},${id})`)
      await sql`insert into audit_log_relation_cdr (audit_log_id,cdr_id) values ${sql.join(rows)}`.execute(trx)
    })
  } catch {
    // mysql2 may include the statement and the user's reason in its error.
    throw createError({statusCode:503,statusMessage:'VoIPmonitor audit unavailable'})
  }
}
