// Run from the Linux WebUI release with the intended NUXT_DB_* environment.
// This is a structural check only. Never attempt login or print database values.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import type { RowDataPacket } from 'mysql2/promise'

const policy = [
  'id','is_admin','blocked','password_expired','max_bad_login_attempt','password_expiration_days',
  'relogin_after_inactivity','logout_after_inactivity','ip','number','domain','enable_login_ip',
  'ip_with_proxy','ip_number_domain_or','simple_cdr','no_rtp','hide_cdr_groups','show_only_connected_calls',
  'vlan','custom_headers_cdr','custom_headers_message','anon_pcap_download','can_audit','can_show_fax',
  'can_upload_pcap','can_cdr','can_write_cdr_note','can_play_audio','can_download_audio','can_pcap',
  'can_register','can_activecalls','can_listen_active_call','can_graphs',
]
export const journalReads = {
  cdr: ['ID','calldate','caller','called','duration','connect_duration','id_sensor','callername',
    'caller_domain','called_domain','sipcallerport','sipcalledport','lastSIPresponseNum','a_mos_min_mult10',
    'b_mos_min_mult10','callend','progress_time','payload','whohanged','sipcallerip','sipcalledip',
    'a_ua_id','b_ua_id','lastSIPresponse_id'],
  cdr_ua: ['id','ua'],
  cdr_sip_response: ['id','lastSIPresponse'],
  cdr_next: ['cdr_ID','calldate'],
}

// Keep this file runnable from a release without the Nuxt sources. The unit
// test compares both variants with callRows(callSource(db)) compiled for MySQL.
export function journalProbe(custom:boolean) {
  const identifier=custom ? 'n.`custom_header__Call-ID`' : 'n.fbasename'
  return `select null as price, null as direction, cdr.ID, id_sensor, cdr.calldate, ${identifier} as callId,
    cdr.callername as callerName, cdr.caller_domain as callerDomain, cdr.called_domain as calledDomain,
    sipcallerport as sourcePort, sipcalledport as destinationPort, cdr.caller as caller, cdr.called as called,
    duration, connect_duration, lastSIPresponseNum, a_mos_min_mult10, b_mos_min_mult10, callend, progress_time,
    payload, whohanged, a.ua as uaA, b.ua as uaB, response.lastSIPresponse as sipText,
    inet_ntoa(sipcallerip) as source, inet_ntoa(sipcalledip) as destination from cdr
    left join cdr_ua as a on a.id = cdr.a_ua_id left join cdr_ua as b on b.id = cdr.b_ua_id
    left join cdr_sip_response as response on response.id = cdr.lastSIPresponse_id
    left join cdr_next as n on cdr.ID = n.cdr_ID and cdr.calldate = n.calldate where 1 = 1 limit 0`
}

export const requiredReads = {
  ...journalReads,
  users: [...policy,'username','password','secret','req_2fa','id_group','is_gsign_default','is_ms_sign_default','is_shib_default'],
  groups: policy,
  users_settings: ['max_bad_login_attempt','password_expiration_days'],
  user_groups: ['id_user','id_group'],
  users_sensors: ['user_id','sensor_id'],
  groups_sensors: ['group_id','sensor_id'],
  sensors: ['id','id_sensor'],
}
const tables = [...Object.keys(requiredReads),'users_history','audit_log']
type Field = { keyType?:string, source:string, col:string, actions:string, engine:string }
type Summary = { profiles:number, enabled:number, admins:number, readers:number, factor:number,
  audit:number, lockout:number, expiry:number, firstLogin:number|null, missingGroup:number, defaults:number }

const active='coalesce(u.blocked,0)=0 and coalesce(g.blocked,0)=0'
const expiryDays='coalesce(nullif(if(coalesce(u.id_group,0)=0,u.password_expiration_days,g.password_expiration_days),0),s.daysValid,0)'
const profileSource=`from users u left join \`groups\` g on g.id=nullif(u.id_group,0)
  cross join (select max(max_bad_login_attempt) attempts,max(password_expiration_days) daysValid from users_settings) s`
// Native login establishes the lifetime on the first dated history entry.
// Evaluate the policy per user, not against the global size of users_history.
const firstLogins=`select /*+ MAX_EXECUTION_TIME(10000) */ count(*) as firstLogin
  ${profileSource}
  where ${active} and ${expiryDays}>0 and coalesce(u.password_expired,0)=0
    and not exists(select 1 from users_history h where h.user_id=u.id and h.time is not null)`
const historyInsert=['user_id','time','type','addr','user_agent','bad_login_reason']

// Keep credential material and identifying values on the server. These are
// necessary conditions only. The actual GUI policy and client IP still apply.
const counts = `select /*+ MAX_EXECUTION_TIME(10000) */
  count(*) profiles, count(case when active then 1 end) enabled,
  count(case when active and factor then 1 end) factor,
  count(case when active and fallback then 1 end) defaults,
  count(case when active and missingGroup then 1 end) missingGroup,
  count(case when active and auditMode<>0 then 1 end) audit,
  count(case when active and attemptLimit<>0 then 1 end) lockout,
  count(case when active and expiryDays<>0 then 1 end) expiry,
  count(case when active and not factor and not fallback and hasPassword and directAdmin then 1 end) admins,
  count(case when active and not factor and not fallback and hasPassword and canRead=1 then 1 end) readers
 from (
  select ${active} as active,
    coalesce(u.req_2fa,0)<>0 and coalesce(octet_length(u.secret),0)=0 as factor,
    coalesce(u.is_gsign_default,0)<>0 or coalesce(u.is_ms_sign_default,0)<>0 or coalesce(u.is_shib_default,0)<>0 as fallback,
    coalesce(u.id_group,0)<>0 and g.id is null as missingGroup,
    u.is_admin=1 and coalesce(u.id_group,0)=0
      and not exists(select 1 from user_groups ug where ug.id_user=u.id)
      and not exists(select 1 from users_sensors us where us.user_id=u.id)
      and coalesce(u.show_only_connected_calls,0)=0 and coalesce(u.ip,'')='' and coalesce(u.number,'')=''
      and coalesce(u.domain,'')='' and coalesce(u.vlan,'')=''
      and coalesce(u.custom_headers_cdr,'')='' and coalesce(u.custom_headers_message,'')='' as directAdmin,
    char_length(u.username) between 1 and 256 and char_length(trim(u.username))=char_length(u.username)
      and u.username not regexp '[[:cntrl:]]' and coalesce(u.password_expired,0)=0
      and cast(u.password as char) regexp '^([a-fA-F0-9]{32}|[a-fA-F0-9]{64})$' as hasPassword,
    if(coalesce(u.id_group,0)=0,u.can_cdr,g.can_cdr) as canRead,
    if(coalesce(u.id_group,0)=0,u.can_audit,g.can_audit) as auditMode,
    coalesce(nullif(if(coalesce(u.id_group,0)=0,u.max_bad_login_attempt,g.max_bad_login_attempt),0),s.attempts,0) as attemptLimit,
    ${expiryDays} as expiryDays
  ${profileSource}
 ) profiles`

type Read = (statement:string, params?:string[])=>Promise<Record<string,unknown>[]>
export async function inspectCutover(read:Read) {
  const issues:string[]=[]
  const fields=await read(`select c.table_name as source,c.column_name as col,c.column_key as keyType,c.privileges as actions,t.engine as engine
    from information_schema.columns c join information_schema.tables t
      on t.table_schema=c.table_schema and t.table_name=c.table_name
    where c.table_schema=database() and c.table_name in (${tables.map(()=>'?').join(',')})`,tables) as Field[]
  function check(table:string,columns:string[],action='select',innodb=false) {
    const missing=columns.filter(col=>!fields.some(f=>f.source===table && f.col.toLowerCase()===col.toLowerCase() &&
      f.actions.toLowerCase().split(',').includes(action) && (!innodb || f.engine==='InnoDB')))
    if (missing.length) issues.push((missing.length===columns.length && columns.length>1 ? table : table+'.'+missing.join(','))+
      ' needs '+action.toUpperCase()+(innodb?' on InnoDB':'')+' or is unavailable')
    return !missing.length
  }
  let calls:boolean|null=null
  let summary:Summary|null=null
  let profilesVisible=true, journalVisible=true
  const stock=fields.some(f=>f.source==='sensors' && f.col==='id_sensor' && f.keyType==='PRI')
  if(stock) {
    const refs=await read(`select distinct table_name as source from information_schema.key_column_usage
      where table_schema=database() and referenced_table_schema=database() and referenced_table_name='sensors'
        and table_name in ('users_sensors','groups_sensors') and column_name='sensor_id'
        and referenced_column_name='id_sensor'`)
    if(refs.length!==2) issues.push('Missing stock sensor bindings')
  }
  for (const [table,columns] of Object.entries(requiredReads)) {
    if(stock && table==='sensors') { check(table,['id_sensor']); continue }
    if (check(table,columns)) continue
    if (Object.hasOwn(journalReads,table)) journalVisible=false
    else profilesVisible=false
  }
  if (journalVisible) {
    const custom=fields.some(f=>f.source==='cdr_next' && f.col.toLowerCase()==='custom_header__call-id')
    if (check('cdr_next',[custom?'custom_header__Call-ID':'fbasename'])) {
      try { await read(journalProbe(custom)) }
      catch (error) {
        const code=(error as {code?:string})?.code
        if (!code || !['ER_TABLEACCESS_DENIED_ERROR','ER_COLUMNACCESS_DENIED_ERROR','ER_NO_SUCH_TABLE','ER_BAD_FIELD_ERROR'].includes(code)) throw error
        issues.push('CDR journal SELECT failed: '+code)
      }
    }
  }
  if (fields.some(f=>f.source==='cdr' && f.col.toLowerCase()==='id' && f.actions.toLowerCase().split(',').includes('select'))) {
    calls=Number((await read('select exists(select ID from cdr limit 1) as present'))[0]?.present)===1
    if (!calls) issues.push('No CDR')
  }
  if (profilesVisible) {
    const rules=await read(`select 1 from users_settings where coalesce(max_bad_login_attempt,0)<>0
      or coalesce(password_expiration_days,0)<>0 limit 2`)
    if (rules.length>1) issues.push('Ambiguous global login policy')
    const [row]=await read(counts)
    if (!row) throw Error('Missing counts')
    const keys=['profiles','enabled','admins','readers','factor','audit','lockout','expiry','missingGroup','defaults'] as const
    summary=Object.fromEntries(keys.map(k=>{
      const value=Number(row[k])
      if (row[k]==null || !Number.isSafeInteger(value) || value<0) throw Error('Invalid count')
      return [k,value]
    })) as Summary
    summary.firstLogin=summary.expiry ? null : 0
    if (!summary.profiles) issues.push('No GUI profiles')
    else {
      if (!summary.admins) issues.push('No direct administrator candidate')
      if (!summary.readers) issues.push('No CDR reader candidate')
      if (summary.defaults) issues.push('Unsupported default external profiles')
      if (summary.missingGroup) issues.push('Missing primary group')
      if (summary.audit) check('audit_log',['at','uid','user_name','activity','reason','cdr_id'],'insert')
      if (summary.expiry && check('users_history',['user_id','type','time'],'select',true)) {
        const [history]=await read(firstLogins)
        const missing=Number(history?.firstLogin)
        if (history?.firstLogin==null || !Number.isSafeInteger(missing) || missing<0 || missing>summary.expiry)
          throw Error('Invalid first login count')
        summary.firstLogin=missing
        // Lockout already requires these six columns plus reason.
        if (missing && !summary.lockout) check('users_history',historyInsert,'insert',true)
      }
      if (summary.lockout) {
        check('users',['blocked','blocked_reason'],'update',true)
        check('users_history',['user_id','time','type','bad_login_reason','repeat_counter'],'select',true)
        check('users_history',[...historyInsert,'reason'],'insert',true)
        check('users_history',['repeat_counter'],'update',true)
      }
    }
  }
  return {calls,summary,issues}
}

async function run() {
  const env=process.env
  const database=env.NUXT_DB_NAME ?? 'voipmonitor'
  if (!database.trim() || database!==database.trim() ||
      !env.NUXT_DB_HOST || !env.NUXT_DB_USER || !env.NUXT_DB_PASSWORD || !env.NUXT_DB_CA) throw Error('Connection settings')
  const mysql:typeof import('mysql2/promise')=createRequire(resolve('server/index.mjs'))('mysql2/promise')
  const connection=await mysql.createConnection({
    host:env.NUXT_DB_HOST,port:Number(env.NUXT_DB_PORT || 3306),database,
    user:env.NUXT_DB_USER,password:env.NUXT_DB_PASSWORD,connectTimeout:5000,
    ssl:{ca:readFileSync(env.NUXT_DB_CA),rejectUnauthorized:true},
  })
  try {
    await connection.query('START TRANSACTION READ ONLY')
    const result=await inspectCutover(async (sql,params)=>(await connection.execute<RowDataPacket[]>(sql,params))[0])
    console.log(JSON.stringify(result))
    process.exitCode=result.issues.length ? 1 : 0
  } finally {
    try { await connection.rollback() } finally { await connection.end() }
  }
}

if (import.meta.main) {
  run().catch(()=>{
    console.error('Cannot check the WebUI MySQL connection or its read-only queries')
    process.exitCode=2
  })
}
