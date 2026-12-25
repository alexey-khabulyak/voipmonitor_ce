import { rtpSideColumns } from './native-rtp-side.ts'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { sql, type Kysely } from 'kysely'
import { availableRights, nativeUsername, type Permission } from '../../shared/access.ts'
import { hasRestrictions, nativeLoginIps, scopeList, nativeVisibilitySchema, type Visibility } from '../../shared/visibility.ts'
import { nativeRestrictions, restrictionList, vlanEntries } from '../../shared/nativeAccess.ts'
import { resolveExternalUser, type ExternalUser } from './native-sso.ts'
import { nativeHeaderCatalog, readHeaderRules } from './native-header-rules.ts'
import type { HeaderCatalog } from '../../shared/nativeHeaderRules.ts'
import { codebookKind, type CodebookKind } from '../../shared/nativeCodebooks.ts'
import { nativeReportTables, reportColumns } from './native-reports.ts'
import { scopeParameters } from './native-report-parameters.ts'
import { chartReadColumns, trendReadColumns } from './native-report-charts.ts'
import { measurementColumns } from '../../shared/nativeReportParameters.ts'
import { nativeAttemptLimit, nativeLockWritable, recordNativeLogin } from './native-lockout.ts'
import { recordNativeActivity } from './native-audit-write.ts'
import { addressRange } from './visibility.ts'
import { ipNumber } from './rtp-query.ts'
import type { Schema } from './db.ts'
import type { ServerIdentity } from './unrestricted.ts'

const controls = [
  'blocked','password_expired','max_bad_login_attempt','password_expiration_days',
  'relogin_after_inactivity','logout_after_inactivity',
] as const
const external = ['req_2fa','is_gsign_default','is_ms_sign_default','is_shib_default'] as const
const permissions = {
  calls:'can_cdr', details:'can_cdr', writeNotes:'can_write_cdr_note', play:'can_play_audio',
  wav:'can_download_audio', pcap:'can_pcap', sip:'can_pcap', registrations:'can_register',
  sniffer:'can_livesniffer', ss7:'can_ss7',
  live:'can_activecalls', listen:'can_listen_active_call', charts:'can_graphs',
} as const satisfies Partial<Record<Permission,string>>
const optional = ['can_dashboard','can_svg_paint','can_tracker','can_cdr_share_local_public','can_cdr_share_local_private','can_sensors_operations','can_capture_rules','crules_remove_expire_time','crules_disable_expire_time','hide_change_password','can_activecalls_map','can_edit_codebooks','can_edit_iplookup','name','can_report_functions','can_reports_edit','can_alerts_edit','create_only_private_alerts','can_alerts_show_sent','create_only_private_reports','can_reports_show_sent','can_write_cdr','can_livesniffer','can_ss7','can_sip_msg','can_messages','can_view_content_message','can_view_message_url']
const common = [...new Set(['id','is_admin','ip','number','domain','enable_login_ip','ip_with_proxy','ip_number_domain_or',
  'simple_cdr','no_rtp','hide_cdr_groups','show_only_connected_calls','vlan','custom_headers_cdr','custom_headers_message','anon_pcap_download','can_audit','can_show_fax','can_upload_pcap',
  ...controls,...Object.values(permissions).filter(k=>!optional.includes(k))])]
const columns = (names:string[]) => sql.join(names.map(name=>sql.ref(name)))
export type NativePolicy = Record<string, string|number|null>
export type NativeAccount = { stockSensorKey?:true, changePassword?:true, vlanJournals?:{message:boolean,transactions:boolean}, headers?:HeaderCatalog, attemptLimit?:number, renewalRequired?:true, otp?:'verified'|'rejected'|'setup', otpSetup?:true, expiry?:{days:number,since:string}, codebooks?:CodebookKind[], aliasesReadable?:boolean, ipRoles?:boolean, billingTables?:{prices:boolean}, tracker?:boolean, alertTables?:{edit:boolean,sent:boolean}, reportTables?:ReturnType<typeof nativeReportTables>, auditReadable?:boolean, auditLinks?:ServerIdentity['nativeAuditLinks'], user:NativePolicy, groups:NativePolicy[], bindings:{groupId:number|null, sensor:number|null}[] }
type LoginAttempt = {ip:string,password:string,agent:string,renewal?:boolean,relogin?:boolean,otp?:string,setup?:{key:string,code:string}}
export type NativeReader = (name:string,attempt?:LoginAttempt)=>Promise<NativeAccount|null>
export type NativeSession = { external?:ExternalUser, identity:ServerIdentity, version:string, ip:string, idleMs?:number, reloginWindowMs?:number }

// The original user form can store 0 for an empty primary group.
export function primaryGroup(user:NativePolicy) {
  return user.id_group==null || user.id_group===0 ? null : Number(user.id_group)
}

// Only fixed descriptions reach the service journal. mysql2 errors can
// contain SQL, personal identifiers and the user agent.
type LoginFailure='users_history write'|'users_history first login INSERT'|
  'users and users_history lockout grants'|'audit_log login INSERT'
function loginFailure(reason:LoginFailure):never {
  console.error('VoIPmonitor sign-in unavailable',reason)
  throw new Error('VoIPmonitor sign-in unavailable')
}

async function loginAudit(trx:Kysely<Schema>,session:NativeSession) {
  try { await recordNativeActivity(trx,session.identity,{activity:91}) }
  catch { loginFailure('audit_log login INSERT') }
}

// GUI 2026.9.2 keeps the Base32 key in users.secret XOR-ed byte by byte with the stored login name.
// GUI profile format: 16 characters, SHA-1, 30 seconds, six digits and the current step only.
export function nativeOtpText(stored:Buffer,username:string) {
  const mask=Buffer.from(username,'utf8')
  if(!stored.length || !mask.length) return null
  const text=Buffer.from(stored.map((byte,i)=>byte^mask[i%mask.length]!)).toString('latin1')
  // A renamed profile or another GUI version leaves no usable key. Fail closed.
  return /^[A-Z2-7]{16,64}$/.test(text) ? text : null
}
function base32Bytes(text:string) {
  let bits=''
  for(const char of text) bits+='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char).toString(2).padStart(5,'0')
  return Buffer.from(bits.slice(0,bits.length-bits.length%8).match(/.{8}/g)!.map(byte=>parseInt(byte,2)))
}
export function nativeOtpKey(stored:Buffer,username:string) {
  const text=nativeOtpText(stored,username)
  return text ? base32Bytes(text) : null
}
// What the stock GUI stores for a Base32 key. Only a printable ASCII login keeps the result valid in the utf8 column.
export function nativeOtpStored(text:string,username:string) {
  if(!/^[A-Z2-7]{16,64}$/.test(text) || !/^[\x20-\x7e]+$/.test(username)) return null
  const mask=Buffer.from(username,'latin1')
  return Buffer.from(Buffer.from(text,'latin1').map((byte,i)=>byte^mask[i%mask.length]!))
}
const otpDigits=(code:string|undefined)=>{
  const digits=code?.replace(/\s/g,'') ?? ''
  return /^\d{6}$/.test(digits) ? digits : null
}
// A code for a key that is not stored yet: the setup dialog of the stock GUI checks it before saving.
export function nativeOtpMatches(text:string,code:string|undefined) {
  const digits=otpDigits(code)
  return !!digits && /^[A-Z2-7]{16,64}$/.test(text) && timingSafeEqual(Buffer.from(nativeOtpCode(base32Bytes(text))),Buffer.from(digits))
}
// Stock "Change User Auth": the key goes to users.secret and the change to users_history.
export async function writeNativeOtp(trx:Kysely<Schema>,id:number,stored:Buffer,client:{ip:string,agent:string},repeat:boolean) {
  const result=await sql`update users set secret=unhex(${stored.toString('hex')}) where id=${id}`.execute(trx)
  if(result.numAffectedRows!==BigInt(1)) throw new Error('2FA key update failed')
  const duplicate=repeat ? sql`on duplicate key update repeat_counter=coalesce(repeat_counter,1)+1` : sql``
  await sql`insert into users_history(user_id,time,type,addr,user_agent,bad_login_reason)
    values(${id},utc_timestamp(),'secret2fa_change',${client.ip},${client.agent.slice(0,1024)},'none') ${duplicate}`.execute(trx)
}
export function nativeOtpCode(key:Buffer,now=Date.now()) {
  const counter=Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(now/30000)))
  const mac=createHmac('sha1',key).update(counter).digest()
  const at=mac[19]!&15
  return String((mac.readUInt32BE(at)&0x7fffffff)%1000000).padStart(6,'0')
}
// The key is read only for a profile whose password has just been verified.
export async function nativeOtpAccepted(trx:Kysely<Schema>,user:NativePolicy,code:string|undefined) {
  const digits=otpDigits(code)
  if(!digits || typeof user.username!=='string') return false
  // STORED is a reserved word in MySQL, the alias must be something else.
  const row=(await sql<{encoded:string|null}>`select hex(secret) as encoded from users where id=${user.id}`.execute(trx)).rows[0]
  const key=typeof row?.encoded==='string' ? nativeOtpKey(Buffer.from(row.encoded,'hex'),user.username) : null
  return !!key && timingSafeEqual(Buffer.from(nativeOtpCode(key)),Buffer.from(digits))
}

// One consistent snapshot for the password, memberships, grants and restrictions.
// GUI 2026.9.2 also challenges voluntary enrollment (req_2fa=0).
// Check presence in MySQL. The key itself is read only to verify a code at sign-in.
export function readNativeAccount(db:Kysely<Schema>, name:string,attempt?:LoginAttempt):Promise<NativeAccount|null> {
  // A first login may establish the start of a password lifetime. Never
  // create a history entry when refreshing a session or inspecting a user.
  return db.transaction().setIsolationLevel(attempt?'serializable':'repeatable read')
    .execute(async trx=>{
      const account=await readProfile(trx,name,attempt)
      if(attempt && !attempt.renewal) {
        const session=nativeSession(account,attempt.ip,attempt.password)
        if(session) await loginAudit(trx,session)
      }
      return account
    })
}

// Resolve aliases and rights in one snapshot, including on session refresh.
export function readExternalAccount(db:Kysely<Schema>,external:ExternalUser,client?:{ip:string,agent:string}) {
  return db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
    const name=await resolveExternalUser(trx,external)
    if (!name) return null
    const account=await readProfile(trx,name)
    if(!account || account.user.username!==name) return null
    const session=client && externalSession(account,client.ip)
    if(client && session) {
      const rights=await historyRights(trx)
      if(rights.insert) await recordNativeLogin(trx,Number(account.user.id),0,'ok',client,undefined,rights.repeat)
        .catch(()=>loginFailure('users_history write'))
      await loginAudit(trx,session)
    }
    return account
  })
}

export function readNativeProfile(trx:Kysely<Schema>,name:string) {
  return readProfile(trx,name)
}

export async function historyRights(trx:Kysely<Schema>) {
  const fields=(await sql<{source:string,col:string,readable:number}>`select c.table_name as source,c.column_name as col,
    find_in_set('select',c.privileges) as readable
    from information_schema.columns c join information_schema.tables t
    on t.table_schema=c.table_schema and t.table_name=c.table_name
    where c.table_schema=database() and t.engine='InnoDB' and (
      (c.table_name='users' and c.column_name in ('password','password_expired') and find_in_set('update',c.privileges))
      or (c.table_name='users' and c.column_name='secret' and find_in_set('update',c.privileges))
      or (c.table_name='users_history' and c.column_name in ('user_id','time','type','addr','user_agent','bad_login_reason')
        and find_in_set('insert',c.privileges))
      or (c.table_name='users_history' and c.column_name='repeat_counter'
        and find_in_set('select',c.privileges) and find_in_set('update',c.privileges))
      or (c.table_name='users_settings' and c.column_name in ('password_min_length','password_min_numbers',
        'password_min_small_letters','password_min_large_letters','password_min_other_chars') and find_in_set('select',c.privileges))
    )`.execute(trx)).rows
  const secret=fields.some(r=>r.source==='users' && r.col==='secret')
  const count=(table:string)=>fields.filter(field=>field.source===table && field.col!=='secret').length
  const repeat=fields.some(r=>r.source==='users_history' && r.col==='repeat_counter')
  const insert=count('users_history')===6+Number(repeat)
  const readable=['user_id','time','type'].every(col=>fields.some(r=>r.source==='users_history' && r.col===col && Number(r.readable)>0))
  // otp: the user may store an own 2FA key, as in the stock "Change User Auth" dialog.
  return {insert,repeat,readable,otp:insert && secret,renew:insert && count('users')===2 && count('users_settings')===5}
}

// A numeric selector reads the author's current policy without credentials.
// Only the login path may look up a password or check OTP enrollment.
async function readProfile(trx:Kysely<Schema>,selector:string|number,attempt?:LoginAttempt):Promise<NativeAccount|null> {
  // Column grants can differ between installations and between users and groups.
  const readable=(await sql<{source:string,col:string,keyType:string,encoding:string|null,can_update:number|string|null,can_insert:number|string|null,can_write:number|string|null}>`select table_name as source,column_name as col,column_key as keyType,character_set_name as encoding,
    (table_name in ('daily_reports','daily_reports_charts','daily_reports_cdr_trends_3d_charts') and find_in_set('update',privileges)>0 and
      (select count(*) from information_schema.tables where table_schema=database()
        and table_name in ('users','groups','daily_reports') and engine='InnoDB')=3 and
      (table_name='daily_reports' or (
        exists(select 1 from information_schema.tables t where t.table_schema=database() and t.table_name=c.table_name and t.engine='InnoDB')
        and (column_name<>'description' or character_maximum_length>=256)
        and (column_name<>'config_chart' or data_type='text'))) and
      (table_name<>'daily_reports' or column_name<>'csv_attachment_format' or
        column_type='enum(''csv_plain'',''csv_zip'',''ods'')') and
      (table_name<>'daily_reports' or column_name not in ('cdr_trends_comp_chart_config','note') or (data_type='text' and character_set_name in ('utf8','utf8mb3','utf8mb4'))) and
      (column_name<>'owner_name' or (character_set_name in ('utf8','utf8mb3','utf8mb4') and character_maximum_length>=128))) as can_update,
    (find_in_set('insert',privileges)>0) as can_insert,
    (data_type='text' and character_set_name in ('utf8','utf8mb3','utf8mb4') and find_in_set('update',privileges)>0) as can_write
    from information_schema.columns c where table_schema=database() and find_in_set('select',privileges)
    and ((table_name in ('users','groups') and column_name in (${sql.join(optional)}))
      or (table_name='users' and column_name='blocked' and find_in_set('update',privileges))
      or (table_name='users_history' and column_name in ('user_id','type','time'))
      or (table_name='hostname' and column_name in ('id','ip','mask','name','port','color'))
      or (table_name='hostname_sensors' and column_name in ('hostname_id','sensor_id'))
      or (table_name='cb_email_groups' and column_name in ('id','descr','email'))
      or (table_name='alerts' and column_name in ('id','descr','private','owner_uid','owner_uid_custom_login','last_run_at','disable','alert_type'))
      or (table_name='alerts_sended' and column_name in ('id','alerts_id','send_time','subject','send_email','content'))
      or (table_name in ('alerts_mute','alerts_groups_mute','alerts_groups','alerts_groups_last','alerts_telegram_chats','alerts_fraud','alerts_trends','alerts_reg_filters') and column_name='alerts_id')
      or (table_name in ('billing','billing_rule','currency','billing_customer_assignment','billing_operator_assignment') and column_name='id')
      or (table_name='cdr' and column_name in ('price_customer_mult1000000','price_operator_mult1000000','price_customer_currency_id','price_operator_currency_id'))
      or (table_name in ('tracker_category','tracker_category_user','tracker_status','tracker_priority','tracker_ticket',
        'tracker_ticket_comment','tracker_ticket_relation_cdr','tracker_change_log') and column_name='id')
      or (table_name='alerts_users_groups' and column_name in ('alerts_id','type','user_id','group_id'))
      or (table_name='sensors' and column_name in ('id','id_sensor','name'))
      or (table_name in ('cdr','message','sip_msg') and column_name='vlan' and data_type in ('smallint','mediumint','int','bigint'))
      or (table_name='cdr' and column_name in ('calldate','connect_duration','sipcallerip','sipcalledip','caller','called'))
      or (table_name='cdr' and column_name in ('packet_loss_perc_mult1000','mos_min_mult10','jitter_mult10','delay_avg_mult100','progress_time','post_bye_delay','response_time_100'))
      or (table_name='cdr' and column_name in ('caller_domain','called_domain','lastSIPresponse_id','a_ua_id','b_ua_id'))
      or (table_name='cdr' and column_name in ('ID','duration','payload','a_saddr','b_saddr','a_rtcp_loss','b_rtcp_loss',${sql.join(rtpSideColumns)}))
      or (table_name='cdr_next' and column_name in ('cdr_ID','calldate','fbasename'))
      or (table_name='daily_reports_cdr' and column_name in ('daily_reports_sended_id','cdr_id'))
      or (table_name='report_problems_settings' and column_name='mos_intervals')
      or (table_name='alerts_sended' and column_name in ('alerts_id','send_time'))
      or (table_name='cdr_sip_response' and column_name in ('id','lastSIPresponse'))
      or (table_name='cdr_ua' and column_name in ('id','ua'))
      or (table_name='cdr' and column_name in (${sql.join(Object.values(measurementColumns).flat())}))
      or (table_name in ('cb_ip_groups','cb_number_groups','cb_domain_groups','cb_ua_groups')
        and column_name in ('id','descr','note','ip','server','trunk','sip_history_group','number','domain','side','ua'))
      or (table_name='daily_reports_charts' and column_name in (${sql.join(chartReadColumns)}))
      or (table_name='daily_reports_cdr_trends_3d_charts' and column_name in (${sql.join(trendReadColumns)}))
      or (table_name in ('cdr_stat_values','cdr_stat_values_dst') and column_name in ('from_time','addr','count_all','count_connected'))
      or (table_name='daily_reports' and column_name='cdr_trends_comp_chart_config')
      or (table_name in ('daily_reports','daily_reports_users_groups','daily_reports_sended') and column_name in (${sql.join(reportColumns)}))
      or (table_name='audit_log' and column_name in ('id','at','user_name','activity','reason','cdr_id','uid','filter_data'))
      or (table_name='audit_log_relation_cdr' and column_name in ('audit_log_id','cdr_id')))`.execute(trx)).rows
  const cols=(name:string)=>readable.filter(r=>r.source===name).length
  const sent=cols('alerts')===8 && cols('alerts_users_groups')===4 && cols('alerts_sended')===6
  const alertTables={sent,edit:sent && cols('cb_email_groups')===3 && ['alerts_mute','alerts_groups_mute','alerts_groups','alerts_groups_last',
    'alerts_telegram_chats','alerts_fraud','alerts_trends','alerts_reg_filters'].every(name=>cols(name)===1)}
  const extra=(source:string)=>optional.filter(col=>readable.some(r=>r.source===source && r.col===col))
  const login=typeof selector==='string'
  const credentials=login ? sql`,password,coalesce(octet_length(secret)>0,0) as hasOtp` : sql``
  const where=login ? sql`username=${selector}` : sql`id=${selector}`
  // Take an exclusive lock before reading any state used for counting. A
  // SELECT-only connection must still work when there is no lockout rule.
  const lock=attempt && readable.some(r=>r.source==='users' && r.col==='blocked') ? sql`for update` : sql``
  const candidates = await sql<NativePolicy>`select ${columns([...common,...extra('users'),...external,'username','id_group'])}
    ${credentials} from users where ${where} limit 2 ${lock}`.execute(trx)
  const user = candidates.rows[0]
  if (!user || candidates.rows.length!==1 || typeof user.username!=='string' ||
      (login ? user.username.toLowerCase()!==selector.toLowerCase() : user.id!==selector)) return null
  const settings = await sql<NativePolicy>`select max_bad_login_attempt,password_expiration_days
    from users_settings where coalesce(max_bad_login_attempt,0)<>0
    or coalesce(password_expiration_days,0)<>0 limit 2`.execute(trx)
  if (settings.rows.length>1) return null
  const links = await sql<{id:number}>`select distinct id_group as id from user_groups
    where id_user=${user.id} limit 21`.execute(trx)
  const ids = new Set(links.rows.map(row=>row.id))
  const primary=primaryGroup(user)
  if (primary!==null) ids.add(primary)
  if (ids.size>20 || [...ids].some(id=>!Number.isSafeInteger(id)||id<1)) return null
  const groups = ids.size ? (await sql<NativePolicy>`select ${columns([...common,...extra('groups')])} from ${sql.table('groups')}
    where id in (${sql.join([...ids])}) order by id`.execute(trx)).rows : []
  if (groups.length!==ids.size) return null
  // Never infer a different security mapping merely because a column is hidden.
  // The manual installation retains the sensor PK and binds both tables to it.
  const stockSensorKey=readable.some(r=>r.source==='sensors' && r.col==='id_sensor' && r.keyType==='PRI')
  if(stockSensorKey) {
    const links=await sql<{source:string}>`select distinct table_name as source from information_schema.key_column_usage
      where table_schema=database() and referenced_table_schema=database() and referenced_table_name='sensors'
        and table_name in ('users_sensors','groups_sensors') and column_name='sensor_id'
        and referenced_column_name='id_sensor'`.execute(trx)
    if(links.rows.length!==2) return null
  }
  const sensorKey=stockSensorKey ? sql`s.id_sensor` : sql`s.id`
  // Both LEFT JOINs keep dangling restrictions visible to the validator.
  const bindings = (await sql<NativeAccount['bindings'][number]>`
    select null as groupId,s.id_sensor as sensor from users_sensors u
      left join sensors s on ${sensorKey}=u.sensor_id where u.user_id=${user.id}
    ${ids.size ? sql`union all select g.group_id as groupId,s.id_sensor as sensor from groups_sensors g
      left join sensors s on ${sensorKey}=g.sensor_id where g.group_id in (${sql.join([...ids])})` : sql``}
    order by groupId,sensor limit 421`.execute(trx)).rows
  if (bindings.length>420) return null
  const auditColumns=new Set(readable.filter(r=>r.source==='audit_log').map(r=>r.col))
  const auditReadable=['id','at','user_name','activity','reason'].every(col=>auditColumns.has(col))
  const auditLinks={
    single:auditColumns.has('cdr_id'),
    filter:auditColumns.has('uid') && auditColumns.has('filter_data'),
    batch:readable.filter(r=>r.source==='audit_log_relation_cdr').length===2,
  }
  const has = (table:string, fields:string[])=>fields.every(field=>readable.some(c=>c.source===table && c.col===field))
  const source = primary===null ? user : groups.find(group=>group.id===primary)
  if (!source) return null
  if(source.vlan && !has('cdr',['vlan'])) return null
  const limit=nativeAttemptLimit(source.max_bad_login_attempt,settings.rows[0]?.max_bad_login_attempt ?? null)
  if (limit===null) return null
  const missingLock=limit>0 && !await nativeLockWritable(trx)
  if(missingLock && !attempt) return null
  const days = passwordDays(source.password_expiration_days,settings.rows[0]?.password_expiration_days ?? null)
  if (days===null) return null
  let firstLogin=false
  let expired=user.password_expired===1
  let expiry:NativeAccount['expiry']
  if (days) {
    if (!has('users_history',['user_id','type','time'])) {
      if(attempt) console.error('VoIPmonitor sign-in unavailable: users_history SELECT')
      return null
    }
    // GUI counts calendar dates from the last change, or the first history
    // entry. A read-only client cannot establish a first login on its own.
    const history=await sql<{since:string,valid:number|string,missing:number|string}>`select
      coalesce(since,utc_timestamp()) as since,since is null as missing,datediff(utc_date(),since)<${days} as valid from (
      select coalesce(max(case when type='password_change' then time end),min(time)) as since
      from users_history where user_id=${user.id}
    ) h where since is null or (since<=utc_timestamp() and datediff(utc_date(),since) is not null)`.execute(trx)
    const since=history.rows[0]?.since
    if (!since || typeof since!=='string') return null
    expiry={days,since}
    firstLogin=Number(history.rows[0]?.missing)===1
    if (!firstLogin && Number(history.rows[0]?.valid)!==1) expired=true
  }
  if (attempt?.renewal && !expired) return null
  if (expired && (!login || !off(source.hide_change_password))) return null
  const writes=login ? await historyRights(trx) : undefined
  const history=off(source.hide_change_password) ? writes : undefined
  if (expired && !history?.renew) {
    if(attempt) console.error('VoIPmonitor sign-in unavailable: password renewal grants')
    return null
  }
  if (firstLogin && !expired && !attempt) return null
  const ipRoles = has('cb_ip_groups',['id','descr','ip','trunk'])
  const codebooks = codebookKind.options.filter(kind=>has('cb_'+kind+'_groups',
    ['id','descr','note',kind,...(kind==='ip'?['server','trunk','sip_history_group']:kind==='domain'?['side']:[])]))
  const aliasesReadable = readable.filter(c=>['hostname','hostname_sensors','sensors'].includes(c.source)).length===(stockSensorKey?10:11)
  const headers=[user,...groups].some(row=>row.custom_headers_cdr || row.custom_headers_message)
    ? await nativeHeaderCatalog(trx) : undefined
  const profile:NativeAccount={...(writes?.otp ? {otpSetup:true as const} : {}),...(stockSensorKey?{stockSensorKey:true as const}:{}),...(history?.renew ? {changePassword:true as const} : {}),headers,user,groups,bindings,...(limit?{attemptLimit:limit}:{}),...(expired ? {renewalRequired:true as const} : {}),expiry,
    vlanJournals:source.vlan ? {message:has('message',['vlan']),transactions:has('sip_msg',['vlan'])} : undefined,
    codebooks,aliasesReadable,auditReadable,auditLinks,ipRoles,alertTables,billingTables:['billing','billing_rule','currency','billing_operator_assignment','billing_customer_assignment']
      .every(t=>has(t,['id'])) ? {prices:has('cdr',['price_customer_mult1000000','price_operator_mult1000000',
        'price_customer_currency_id','price_operator_currency_id'])}:undefined,tracker:readable.filter(r=>r.source.startsWith('tracker_')).length===8,reportTables:nativeReportTables(readable)}
  if (attempt) {
    const rights=limit ? {insert:true,repeat:true} : history ?? await historyRights(trx)
    if(missingLock || (!rights.insert && firstLogin && !expired)) {
      // Do not distinguish a wrong password, a denied IP or a blocked user
      // from any other rejected login, even if the policy cannot be written.
      if(!nativeSession(expired ? renewalProfile(profile) : profile,attempt.ip,attempt.password)) return null
      loginFailure(missingLock ? 'users and users_history lockout grants' : 'users_history first login INSERT')
    }
    // The stock GUI checks the password first and only then the 2FA code.
    const factor=async(valid:boolean)=>!valid || noNativeOtp(user) ? undefined :
      await nativeOtpAccepted(trx,user,attempt.otp) ? 'verified' as const : 'rejected' as const
    if(!rights.insert) {
      const otp=await factor(typeof user.password==='string' && passwordMatches(user.password,attempt.password))
      return otp ? {...profile,otp} : profile
    }
    const client={ip:attempt.ip,agent:attempt.agent,relogin:attempt.relogin}
    const record=(outcome:Parameters<typeof recordNativeLogin>[3])=>
      recordNativeLogin(trx,Number(user.id),limit,outcome,client,firstLogin ? expiry?.since : undefined,rights.repeat)
        .catch(()=>loginFailure('users_history write'))
    if (user.blocked===1 && !attempt.renewal) {
      await record('blocked_account')
      return profile
    }
    const ips=nativeLoginIps.safeParse(source.enable_login_ip??'')
    if(ips.success && !loginAllowed(ips.data,attempt.ip)) {
      if(!firstLogin && !attempt.renewal) await record('blocked_address')
      return null
    }
    // Denials caused by IP, group, unsupported identity or a blocked account
    // are not password errors. Never issue a session from this eligibility check.
    // Required 2FA without a key: the stock GUI lets the password in and opens its setup dialog.
    // Here the key is stored within the same sign-in, and no session exists before that.
    const pending=!off(user.req_2fa) && noNativeOtp(user)
    const probe=pending ? {...profile,user:{...user,hasOtp:1}} : profile
    if (typeof user.password!=='string' || !nativeSession(expired ? renewalProfile(probe) : probe,attempt.ip)) return null
    const valid=passwordMatches(user.password,attempt.password)
    if(valid && pending) {
      if(attempt.renewal || !writes?.otp) return null
      if(!attempt.setup) return {...profile,otp:'setup'}
      const stored=/^[A-Z2-7]{16}$/.test(attempt.setup.key) ? nativeOtpStored(attempt.setup.key,String(user.username)) : null
      if(!stored || !nativeOtpMatches(attempt.setup.key,attempt.setup.code)) {
        await record('bad_2facode')
        return {...profile,otp:'rejected'}
      }
      await writeNativeOtp(trx,Number(user.id),stored,client,rights.repeat).catch(()=>loginFailure('users_history write'))
      // The same type as MySQL returns, so that the next refresh sees an unchanged profile.
      user.hasOtp=typeof user.hasOtp==='string' ? '1' : 1
      profile.otp='verified'
    }
    const otp=profile.otp ?? await factor(valid)
    if(otp==='rejected') {
      // GUI 2026.9.2 records a wrong or missing code and never counts it towards the attempt limit.
      await record('bad_2facode')
      return {...profile,otp}
    }
    if(otp) profile.otp=otp
    if ((!valid && (limit || !firstLogin)) || (valid && !attempt.renewal && !expired)) {
      const blocked=await record(valid?'ok':'bad_password')
      if (blocked) return {...profile,user:{...user,blocked:1}}
    }
    if (!valid) return null
  }
  return profile
}

const sessionKey = randomBytes(32)
// mysql2 returns computed integer columns as strings when bigNumberStrings is enabled.
export function noNativeOtp(user:NativePolicy) {
  return user.hasOtp===0 || user.hasOtp==='0'
}
const off = (value:unknown) => value===null || value===0
export function passwordDays(profile:unknown,global:unknown) {
  const valid=(n:unknown)=>off(n) || (typeof n==='number' && Number.isInteger(n) && n>0 && n<=365)
  if (!valid(profile) || !valid(global)) return null
  return Number(profile || global || 0)
}
// GUI 2026.9.2 stores the proxy checkbox in TEXT, unlike its OR flag.
export function readCdrRestrictions(row:NativePolicy) {
  const flag=row.ip_with_proxy
  // The user form of GUI 2026.9.2 saves an empty string for an unchecked box, with or without an IP list.
  const unset=off(flag) || flag===''
  if(!unset && flag!==1 && flag!=='0' && flag!=='1') return null
  if(!off(row.ip_number_domain_or) && row.ip_number_domain_or!==1) return null
  const parsed=nativeRestrictions.safeParse({
    ips:row.ip===null?'':row.ip,numbers:row.number===null?'':row.number,domains:row.domain===null?'':row.domain,
    vlans:row.vlan===null?'':row.vlan,
    proxy:flag===1 || flag==='1',combine:row.ip_number_domain_or===1?'any':'all',
  })
  return parsed.success ? parsed.data : null
}
function loginAllowed(list:string,ip:string) {
  if (!list) return true
  const address = ip.replace(/^::ffff:/,'')
  if (!isIPv4(address)) return false
  const n = ipNumber(address)
  return scopeList(list).some(entry=>{
    const [first,last] = addressRange(entry)
    return n>=first && n<=last
  })
}

// Legacy digests are accepted solely for verification of existing accounts.
// No password, digest or complete database row is retained in the session.
function passwordMatches(stored:string, password:string) {
  const algorithm = stored.length===64 ? 'sha256' : 'md5'
  const actual = createHash(algorithm).update(password,'utf8').digest()
  return timingSafeEqual(actual,Buffer.from(stored,'hex'))
}
function cdrPolicy({headers,user,groups,bindings,expiry,attemptLimit}:NativeAccount,viewer:'session'|'auditAuthor') {
  // The official CDR list uses one restrictions profile and the union of
  // personal and primary-group sensors. Additional memberships do not
  // contribute filters or sensor ids. Still validate all security controls.
  const primary=primaryGroup(user)
  const source=primary===null ? user : groups.find(group=>group.id===primary)
  if(!source) return null
  const limit=nativeAttemptLimit(source.max_bad_login_attempt,attemptLimit ?? null)
  if(limit===null || limit!==(attemptLimit ?? 0)) return null
  // Only a profile read in the same transaction as the age check may use
  // a nonzero lifetime. The stable start date participates in session revocation.
  const days=passwordDays(source.password_expiration_days,expiry?.days ?? null)
  if(days===null || (days && (!expiry?.since || expiry.days!==days))) return null
  const policies = [user,...groups]
  const scopes:Visibility[] = []
  if (bindings.some(b=>!Number.isSafeInteger(b.sensor) || !b.sensor || b.sensor<1 ||
    (b.groupId!==null && !groups.some(g=>g.id===b.groupId)))) return null
  const sensors=[...new Set(bindings.filter(b=>b.groupId===null || b.groupId===primary).map(b=>b.sensor))]
  for (const policy of policies) {
    // Validate all timer values. Only the effective profile sets the deadlines.
    if (controls.some(key=>{
      const value=policy[key]
      if (off(value)) return false
      if (key==='max_bad_login_attempt') return nativeAttemptLimit(value,null)===null
      if (key==='password_expiration_days') return passwordDays(value,null)===null
      if (key!=='relogin_after_inactivity' && key!=='logout_after_inactivity') return true
      return typeof value!=='number' || !Number.isInteger(value) || value<1 || value>65535
    }) ||
      ['show_only_connected_calls','hide_cdr_groups','no_rtp','simple_cdr'].some(key=>!off(policy[key]) && policy[key]!==1)) return null
    const restrictions=readCdrRestrictions(policy)
    const filters=readHeaderRules(policy,headers)
    if(!restrictions || !filters) return null
    if(policy!==source) continue
    const {vlans,...parties}=restrictions
    const rule = nativeVisibilitySchema.safeParse({
      ...parties,sensors:sensors.join(','),ips:restrictionList(restrictions.ips),
      numbers:restrictionList(restrictions.numbers),domains:restrictionList(restrictions.domains),
    })
    if (!rule.success) return null
    // CDR.LISTING with user_id takes party/sensor filters from the author,
    // but the connected-only switch belongs to the logged-in viewer.
    const scope:Visibility=rule.data
    if(vlans) scope.vlans=vlanEntries(vlans).map(Number)
    if(filters.cdr.length) scope.cdrHeaders=filters.cdr
    if(filters.message.length) scope.messageHeaders=filters.message
    if(viewer==='session' && source.show_only_connected_calls===1) scope.connectedOnly=true
    if(hasRestrictions(scope)) scopes.push(scope)
  }
  // is_admin belongs to the same effective profile as can_*. Extra group
  // memberships never confer admin rights. Keep visibility and audit controls.
  const admin=source.is_admin===1 && !scopes.length && off(source.simple_cdr) &&
    off(source.no_rtp) && off(source.hide_cdr_groups) && policies.every(row=>off(row.anon_pcap_download))
  if (!admin) return {source,policies,scopes,admin}
  const effective={...source}
  for(const key of [...Object.values(permissions),'can_show_fax','can_upload_pcap',
    ...optional.filter(key=>key.startsWith('can_'))]) effective[key]=1
  return {source:effective,policies,scopes,admin}
}

export function nativeAuthorScopes(data:NativeAccount|null):Visibility[]|null {
  if(!data || data.renewalRequired) return null
  const policy=cdrPolicy(data,'auditAuthor')
  if(!policy || policy.source.can_cdr!==1 || !availableRights(...policy.scopes).includes('calls')) return null
  return policy.scopes
}

function executionRights(rights:ReturnType<typeof nativeReportTables>['execution'],alerts:boolean,restricted:boolean) {
  return rights && {...rights,alerts:rights.alerts && alerts && !restricted}
}

// A scheduled job has no login cookie. Always rebuild its owner's current
// CDR restrictions and group rights from the same DB snapshot as the job.
export async function nativeShareAuthor(trx:Kysely<Schema>,uid:number,rtp:boolean) {
  const data=await readProfile(trx,uid)
  if(!data || data.renewalRequired || data.user.blocked===1) return false
  const policy=cdrPolicy(data,'session')
  return !!policy && !policy.scopes.length && policy.source.can_cdr_share_local_public===1 &&
    policy.source.can_cdr===1 && policy.source.simple_cdr!==1 && policy.source.can_pcap===1 &&
    (!rtp || policy.source.no_rtp!==1) && policy.policies.every(row=>off(row.anon_pcap_download))
}

export async function canRunNativeAlert(trx:Kysely<Schema>,uid:number) {
  if (!Number.isSafeInteger(uid) || uid<1) return false
  const data=await readProfile(trx,uid)
  if (!data || data.renewalRequired || data.user.blocked===1) return false
  const policy=cdrPolicy(data,'session')
  return !!policy && !policy.scopes.length && policy.source.can_cdr===1 && policy.source.can_alerts_edit===1 &&
    policy.source.simple_cdr!==1 && policy.source.no_rtp!==1
}

export async function reportPrincipal(trx:Kysely<Schema>,uid:number):Promise<ServerIdentity|null> {
  if (!Number.isSafeInteger(uid) || uid<1) return null
  const data=await readProfile(trx,uid)
  if (!data || data.renewalRequired || data.user.blocked===1) return null
  const policy=cdrPolicy(data,'session')
  if (!policy || policy.source.can_cdr!==1 || policy.source.can_reports_edit!==1 ||
      !availableRights(...policy.scopes).includes('calls') || !data.reportTables?.definitions) return null
  const {source,scopes}=policy
  return {id:'gui:'+uid,name:String(data.user.username),provider:'voipmonitor',grants:['calls'],pending:false,
    restricted:!!scopes.length,scopes,nativeActions:{
      auditMode:0,journals:'none',fax:false,uploadPcap:false,messageFile:false,reportDefinitions:true,
      reportPreview:data.reportTables.preview,
      reportMetrics:data.reportTables.metrics,
      reportExecution:executionRights(data.reportTables.execution,source.can_alerts_edit===1,scopes.length>0),
      ...(data.reportTables.send ? {reportSend:true} : {}),
      ...(data.reportTables.toggle ? {reportToggle:true} : {}),
      ...(source.no_rtp===1 ? {noRtp:true} : {}),
      ...(source.simple_cdr===1 ? {simpleCdr:true} : {}),
    }}
}

export async function readAuthorScopes(trx:Kysely<Schema>,uid:number) {
  if(!Number.isSafeInteger(uid) || uid<1) return null
  return nativeAuthorScopes(await readProfile(trx,uid))
}

function renewalProfile(data:NativeAccount):NativeAccount|null {
  if (!data.renewalRequired || (!off(data.user.password_expired) && data.user.password_expired!==1)) return null
  return {...data,renewalRequired:undefined,user:{...data.user,password_expired:0}}
}

// Verify current credentials and all other policies for this one operation.
// Never return an authenticated identity for an expired password.
export function mayRenewPassword(data:NativeAccount|null,ip:string,current:string) {
  return !!data && !!nativeSession(renewalProfile(data),ip,current)
}

// The stock help says that an external sign-in ignores 2FA. That path is not verified, so it stays closed.
export function externalSession(data:NativeAccount|null,ip:string) {
  return data && noNativeOtp(data.user) && off(data.user.req_2fa) ? nativeSession(data,ip) : null
}

export function nativeSession(data:NativeAccount|null, ip:string, password?:string):NativeSession|null {
  if (!data || data.renewalRequired || data.otp==='rejected' || data.otp==='setup') return null
  const {user} = data
  if (typeof user.id!=='number' || !Number.isSafeInteger(user.id) || user.id<1 ||
      typeof user.username!=='string' || !nativeUsername.safeParse(user.username).success ||
      typeof user.password!=='string' || !/^(?:[a-f0-9]{32}|[a-f0-9]{64})$/i.test(user.password) ||
      (!noNativeOtp(user) && user.hasOtp!==1 && user.hasOtp!=='1') ||
      // Required 2FA without a key: no session until the key is stored at sign-in.
      external.some(key=>!off(user[key]) && (key!=='req_2fa' || noNativeOtp(user)))) return null
  // A password alone never authenticates an enrolled profile. Only the sign-in path sets the mark.
  if (password!==undefined && !noNativeOtp(user) && data.otp!=='verified') return null
  if (password!==undefined && (!password.trim() || !passwordMatches(user.password,password))) return null
  const policy=cdrPolicy(data,'session')
  if(!policy) return null
  const {source,policies,scopes}=policy
  // Only the effective profile restricts the address. Still reject unknown
  // formats on any linked profile, as for the other native restrictions.
  for(const row of policies) {
    const list=nativeLoginIps.safeParse(row.enable_login_ip===null?'':row.enable_login_ip)
    if(!list.success || (row===source && !loginAllowed(list.data,ip))) return null
  }
  const allowed = availableRights(...scopes)
  const simple=source.simple_cdr===1
  const raw=policies.every(row=>off(row.anon_pcap_download))
  const grants:Permission[] = (Object.keys(permissions) as (keyof typeof permissions)[]).filter(key=>
    !(simple && (key==='details' || key==='writeNotes')) &&
    allowed.includes(key) && source[permissions[key]]===1 && (raw || (key!=='sip' && key!=='pcap')))
  if (!simple && !scopes.length && source.no_rtp!==1 && grants.includes('calls')) {
    if(source.can_dashboard===1) grants.push('dashboard')
    if(source.can_svg_paint===1) grants.push('network')
    if(source.can_graphs===1 && source.hide_cdr_groups!==1) grants.push('summary')
  }
  if (data.aliasesReadable && source.can_edit_iplookup===1 && allowed.includes('aliases')) grants.push('aliases')
  if(!simple && source.can_write_cdr===1 && grants.includes('calls') && allowed.includes('deleteCdr')) grants.push('deleteCdr')
  // Each branch of the combined journal must be independently filterable.
  const vlan=scopes.some(scope=>scope.vlans?.length)
  const text=source.can_messages===1 && (!vlan || data.vlanJournals?.message===true)
  const transactions=source.can_sip_msg===1 && (!vlan || data.vlanJournals?.transactions===true)
  const auditMode=source.can_audit??0
  if(auditMode!==0 && auditMode!==1 && auditMode!==2) return null
  const editBooks = source.can_edit_codebooks===1
  const readBooks = editBooks || (source.can_edit_codebooks===0 && grants.includes('calls') && !simple)
  const books = !scopes.length && readBooks && data.codebooks?.length ? data.codebooks : undefined
  const admin=policy.admin
  const transfer=admin && !!data.reportTables?.transfer
  const parameters=scopeParameters(data.reportTables?.parameters,source.can_alerts_edit===1)
  const privacy=source.create_only_private_reports===0 && !!data.reportTables?.privacy
  const mask=Number(source.can_capture_rules)
  const captureMask=!scopes.length && Number.isInteger(mask) && (mask===1 || mask>=2 && mask<=30 && !(mask&1)) ? mask : 0
  if(!scopes.length && (admin || source.can_sensors_operations===1)) grants.push('sensors')
  if(captureMask) grants.push('capture')
  const billing=admin && !!data.billingTables && grants.includes('details')
  if(billing) grants.push('billing')
  const fullCdr=!scopes.length && grants.includes('details')
  const share=fullCdr && grants.includes('sip') && source.can_cdr_share_local_public===1
  if(fullCdr && data.tracker && source.can_tracker===1) grants.push('tickets')
  if(share) grants.push('share')
  const alertAccess=!scopes.length && grants.includes('calls') && !simple && source.no_rtp!==1
  const nativeActions = {
    ...(data.changePassword && off(source.hide_change_password) ? {changePassword:true as const} : {}),
    ...(data.otpSetup ? {otpSetup:noNativeOtp(user) ? 'new' as const : 'change' as const} : {}),
    ...billing && data.billingTables?.prices ? {billingPrices:true as const,
      ...(source.can_write_cdr===1 ? {billingApply:true as const} : {})} : {},
    ...fullCdr && source.can_cdr_share_local_private===1 ? {privateShare:true as const} : {},
    ...share && !process.env.VOIPUI_SHARE_KEY ? {temporaryShares:true as const} : {},
    ...alertAccess && data.alertTables?.edit && source.can_alerts_edit===1 ? {alertEdit:true as const,
      ...(source.create_only_private_alerts!==0 ? {privateAlerts:true as const} : {})} : {},
    ...alertAccess && data.alertTables?.sent && source.can_alerts_show_sent===1 ? {alertSent:true as const} : {},
    ...captureMask && source.can_sensors_operations===1 ? {captureReload:true as const} : {},
    ...captureMask ? {captureMask,...(!admin && ![source.crules_remove_expire_time,source.crules_disable_expire_time]
       .every(v=>v===null||v===0) ? {captureReadOnly:true as const} : {})} : {},
    ...(allowed.includes('live') && source.can_activecalls_map===1 ? {liveMap:true as const} : {}),
    ...(books ? {codebooks:books} : {}),
    ...(books && editBooks ? {codebookEdit:true as const} : {}),
    // Report Generator is independent of can_cdr, daily reports and sent mail.
    ...(source.can_report_functions===1 && allowed.includes('reports') ? {manualReport:true as const} : {}),
    ...(source.can_reports_edit===1 && data.reportTables?.definitions ? {reportDefinitions:true as const} : {}),
    ...(source.can_reports_edit===1 && data.reportTables?.preview && grants.includes('calls')
      ? {reportPreview:data.reportTables.preview,reportMetrics:data.reportTables.metrics,
        reportExecution:executionRights(data.reportTables.execution,source.can_alerts_edit===1,scopes.length>0)} : {}),
    ...(source.can_reports_edit===1 && data.reportTables?.period ? {reportPeriod:true as const} : {}),
    ...(source.can_reports_edit===1 && data.reportTables?.definitions && parameters
      ? {reportParameters:parameters} : {}),
    ...(source.can_reports_edit===1 && data.reportTables?.definitions && data.reportTables.schedule
      ? {reportSchedule:data.reportTables.schedule} : {}),
    ...(source.can_reports_edit===1 && data.reportTables?.definitions && data.reportTables.output
      ? {reportOutput:data.reportTables.output} : {}),
    ...(source.can_reports_edit===1 && data.reportTables?.definitions && (transfer || privacy)
      ? {reportSettings:{admin,transfer,privacy}} : {}),
    ...(source.can_reports_edit===1 && data.reportTables?.definitions && (admin || primaryGroup(user)!==null)
      ? {reportSharing:admin ? 'admin' as const : 'group' as const} : {}),
    ...(source.can_reports_edit===1 && data.reportTables?.definitions && data.reportTables.create &&
      (source.create_only_private_reports===0 || source.create_only_private_reports===1)
      ? {reportCreate:{privateOnly:source.create_only_private_reports===1, admin}} : {}),
    ...(source.can_reports_edit===1 && data.reportTables?.definitions && data.reportTables.rename ? {reportRename:true as const} : {}),
    ...(source.can_reports_show_sent===1 && data.reportTables?.sent ? {sentReports:true as const} : {}),
    ...(source.can_reports_show_sent===1 && data.reportTables?.archive && grants.includes('calls') && !scopes.length && !simple && source.no_rtp!==1
      ? {reportArchive:true as const} : {}),
    ...(source.can_reports_edit===1 && data.reportTables?.send && grants.includes('calls')
      ? {reportSend:true as const} : {}),
    ...(source.can_reports_edit===1 && data.reportTables?.toggle && grants.includes('calls')
      ? {reportToggle:true as const} : {}),
    ...(!simple && data.ipRoles && grants.includes('calls') ? {cdrDirection:true as const} : {}),
    ...(source.no_rtp===1 ? {noRtp:true as const} : {}),
    ...(simple ? {simpleCdr:true as const} : {}),
    ...(simple || source.hide_cdr_groups===1 ? {hideCdrGroups:true as const} : {}),
    ...(scopes.some(scope=>scope.connectedOnly) ? {connectedOnly:true as const} : {}),
    auditMode,
    fax:!simple && source.can_show_fax===1, uploadPcap:source.can_upload_pcap===1,
    journals:text ? transactions?'all':'messages' : transactions?'transactions':'none',
    messageFile:text && source.can_view_content_message===1 && source.can_view_message_url===1,
  } as const
  if(nativeActions.journals!=='none' && allowed.includes('messages')) grants.push('messages')
  if (admin) {
    grants.push('users','groups','system','directories','dtmf','dtmfDigits')
    if(data.auditReadable) grants.push('audit')
  }
  const identity:ServerIdentity = { id:'gui:'+user.id, name:user.username, provider:'voipmonitor', pending:false, nativeActions,
    ...(data.stockSensorKey ? {stockSensorKey:true as const} : {}),
    ...(grants.includes('audit') && data.auditLinks ? {nativeAuditLinks:data.auditLinks} : {}),
    ...(auditMode===2 && typeof user.name==='string' && user.name ? {nativeAuditName:user.name} : {}),
    grants, ...(scopes.length ? {scopes,restricted:true} : {}) }
  const logout=Number(source.logout_after_inactivity)
  const relogin=Number(source.relogin_after_inactivity)
  const lock=relogin>0 && (!logout || relogin<logout)
  const minutes=lock ? relogin : logout
  return { identity,ip,...(minutes ? {idleMs:minutes*60000} : {}),
    ...(lock ? {reloginWindowMs:logout ? (logout-relogin)*60000 : Infinity} : {}),
    // The mark of a verified code belongs to one sign-in, not to the profile a refresh compares.
    version:createHmac('sha256',sessionKey).update(JSON.stringify({...data,otp:undefined})).digest('hex') }
}
