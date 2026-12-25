import { deletePrivilege } from './native-privileges.ts'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { sql, type Kysely } from 'kysely'
import { createError, isError } from 'h3'
import { encodeHeaders, headerSources, parseHeaders } from '../../shared/nativeHeaderRules.ts'
import { nativeHeaderCatalog } from './native-header-rules.ts'
import { restrictionColumns, restrictionKeys, restrictionLists, emptyRestrictions, reasonFits, loginKeys, loginFields, type LoginSettings, captureMask, nativeAuditMode, nativeGrantKeys, type NativeChange, type NativeUpdate, type NativeDirectory, type NativeEntry } from '../../shared/nativeAccess.ts'
import type { Schema } from './db.ts'
import { readCdrRestrictions, historyRights, mayRenewPassword, nativeOtpAccepted, nativeOtpMatches, nativeOtpStored, nativeOtpText, nativeSession, noNativeOtp, primaryGroup, readNativeProfile, writeNativeOtp, type NativePolicy } from './native-auth.ts'
import { bindingAccess, readBindings, planBindings, writeBindings } from './native-bindings.ts'
import { inspectRemoval } from './native-removal.ts'
import { nativeLockWritable } from './native-lockout.ts'
import type { ServerIdentity } from './unrestricted.ts'

// A column-level MySQL grant may hide defaults from information_schema.
// Allow creation only when all stock permission fields are writable.
const stockGrants = [...nativeGrantKeys,'can_capture_rules','can_audit']
const key = randomBytes(32)
const tables = { user:'users', group:'groups' } as const
const common = ['id','name','blocked','is_admin']
const fields = (names:string[])=>sql.join(names.map(n=>sql.ref(n)))
const userFields = ['username','email','id_group','password','req_2fa','is_gsign_default','is_ms_sign_default','is_shib_default','gsign_emails','ms_sign_emails']
const policyFields = ['password_min_length','password_min_numbers','password_min_small_letters','password_min_large_letters','password_min_other_chars']
type Privilege = { may_remove:number, engine:string, source:string, col:string, actions:string, encoding:string|null, capacity:number|null }
function refuse(statusCode:number):never { throw createError({statusCode,statusMessage:'Native directory request rejected'}) }

// "Is administrator" of the stock user form. WebUI gives full rights only to a personal
// profile without restrictions, so no other profile may receive or keep the flag here.
// Returns the value to store, or undefined to leave the column as it is.
export function adminFlag(change:NativeChange, target:NativeEntry|undefined, allowed:boolean) {
  if(change.kind!=='user') return target ? undefined : 0
  const flagged=!!target?.administrator
  if(!change.administrator) {
    // The stock form clears the flag of another administrator the same way.
    if(!flagged) return target ? undefined : 0
    if(!allowed) refuse(403)
    return 0
  }
  if(!flagged && !allowed) refuse(403)
  const rules=target ? target.restrictions : emptyRestrictions
  const links=change.bindings ?? target?.bindings
  const headers=headerSources.map(source=>change.headerRules?.[source] ?? target?.headerRules?.[source])
  // Unreadable limits cannot be shown to be empty.
  if(!rules || links===null || headers.includes(null)) refuse(403)
  const lists={...rules,...change.restrictions}
  if(change.group!==null || restrictionLists.some(field=>lists[field.key].trim()) || links?.length ||
    headers.some(rows=>rows?.length)) refuse(422)
  return flagged ? undefined : 1
}

// "Name" of the stock user form, users.name. The form requires it and refuses to save a row without one,
// so a new profile always gets a name where the column can be written. Returns the value to store.
export function displayName(change:NativeChange, existing:boolean, allowed:boolean, latin1:boolean) {
  if(change.kind!=='user') return undefined
  if(change.fullName===undefined) {
    if(!existing && allowed) refuse(400)
    return undefined
  }
  if(!allowed) refuse(403)
  if(!reasonFits(change.fullName,latin1)) refuse(400)
  return change.fullName
}

export function nativeAdministrator(actor:ServerIdentity) {
  return actor.provider==='voipmonitor' && !actor.pending && !actor.restricted && !actor.numberMask && !actor.scopes?.length &&
    actor.grants.includes('users') && actor.grants.includes('groups')
}

export function nativePasswordValid(password:string, settings:NativePolicy[]) {
  const match = (pattern:RegExp)=>password.match(pattern)?.length ?? 0
  const values = [password.length,match(/[0-9]/g),match(/[a-z]/g),match(/[A-Z]/g),match(/[^a-zA-Z0-9]/g)]
  return settings.every(row=>policyFields.every((name,i)=>values[i]!>=Number(row[name]??0)))
}

// factor: the sign-in path has verified the 2FA code already, an open session sends the code itself.
export async function renewNativePassword(db:Kysely<Schema>,name:string,ip:string,current:string,next:string,agent:string,sessionId?:string,
  factor:{verified?:boolean,code?:string}={}) {
  return db.transaction().setIsolationLevel('serializable').execute(async trx=>{
    // Recheck the credentials, policy and current permissions under the same lock as the write.
    const locked=await sql<{id:number}>`select id from users where username=${name} limit 2 for update`.execute(trx)
    if (locked.rows.length!==1) return 'denied' as const
    const account=await readNativeProfile(trx,name)
    if (!account || locked.rows[0]!.id!==account.user.id) return 'denied' as const
    const enrolled=!noNativeOtp(account.user)
    const checked={...account,...(enrolled ? {otp:'verified' as const} : {})}
    if(sessionId!==undefined) {
      const verified=nativeSession(checked,ip,current)?.identity
      if(!verified?.nativeActions?.changePassword || verified.id!==sessionId) return 'denied' as const
      // Like the stock "Change User Auth" dialog: the current password and the current 2FA code.
      if(enrolled && !await nativeOtpAccepted(trx,account.user,factor.code)) return 'otp' as const
    } else if(!mayRenewPassword(checked,ip,current) || (enrolled && !factor.verified)) return 'denied' as const
    const settings=(await sql<NativePolicy>`select ${fields(policyFields)} from users_settings lock in share mode`.execute(trx)).rows
    if (next===current || !nativePasswordValid(next,settings)) return 'invalid' as const
    const id=locked.rows[0]!.id
    const hash=createHash('sha256').update(next,'utf8').digest('hex')
    const result=await sql`update users set password=${hash},password_expired=0 where id=${id}`.execute(trx)
    if (result.numAffectedRows!==BigInt(1)) throw new Error('Password update failed')
    await sql`insert into users_history(user_id,time,type,addr,user_agent,bad_login_reason)
      values(${id},utc_timestamp(),'password_change',${ip},${agent.slice(0,1024)},'none')`.execute(trx)
    return 'gui:'+id
  })
}

// The signed-in user stores an own 2FA key. The stock dialog asks for the password, the current code
// when a key exists, and a code of the new key before it saves anything.
export async function setNativeOtp(db:Kysely<Schema>,name:string,ip:string,current:string,sessionId:string,
  input:{key:string,code:string,currentCode?:string},agent:string) {
  return db.transaction().setIsolationLevel('serializable').execute(async trx=>{
    const locked=await sql<{id:number}>`select id from users where username=${name} limit 2 for update`.execute(trx)
    if (locked.rows.length!==1) return 'denied' as const
    const account=await readNativeProfile(trx,name)
    if (!account || locked.rows[0]!.id!==account.user.id) return 'denied' as const
    const enrolled=!noNativeOtp(account.user)
    const verified=nativeSession({...account,...(enrolled ? {otp:'verified' as const} : {})},ip,current)?.identity
    if(!verified?.nativeActions?.otpSetup || verified.id!==sessionId) return 'denied' as const
    if(enrolled && !await nativeOtpAccepted(trx,account.user,input.currentCode)) return 'otp' as const
    const stored=/^[A-Z2-7]{16}$/.test(input.key) ? nativeOtpStored(input.key,String(account.user.username)) : null
    if(!stored) return 'invalid' as const
    if(!nativeOtpMatches(input.key,input.code)) return 'code' as const
    const id=locked.rows[0]!.id
    await writeNativeOtp(trx,id,stored,{ip,agent},(await historyRights(trx)).repeat)
    return 'gui:'+id
  })
}

export function nativeEntries(rows:NativePolicy[], users:boolean, locked:Set<number>) {
  return rows.map((row):NativeEntry=>{
    const id=Number(row.id)
    const group = users ? primaryGroup(row) : null
    const audit=nativeAuditMode.safeParse(row.can_audit??0)
    const capture=captureMask.safeParse(row.can_capture_rules??0)
    const unusual= nativeGrantKeys.some(k=>row[k]!=null && row[k]!==0 && row[k]!==1)
    // A 2FA key and its requirement are edited in this form. External sign-in settings are not.
    const external = users && ((!noNativeOtp(row) && row.hasOtp!==1 && row.hasOtp!=='1') ||
      ['is_gsign_default','is_ms_sign_default','is_shib_default','gsign_emails','ms_sign_emails'].some(k=>!!row[k]))
    const login:LoginSettings={}
    for(const key of loginKeys) {
      const n=row[key]
      if(n===0 || n===null) login[key]=null
      else if(typeof n==='number' && Number.isInteger(n) && n>0 && n<=loginFields[key].max) login[key]=n
    }
    return {
      ...(restrictionKeys.every(k=>row[restrictionColumns[k]]!==undefined)
        ? {restrictions:readCdrRestrictions(row)} : {}),
      ...(row.enable_login_ip!==undefined ? {loginIps:String(row.enable_login_ip??'')} : {}),
      ...(row.blocked_reason!==undefined ? {blockedReason:row.blocked_reason===null ? null : String(row.blocked_reason)} : {}),
      ...(users && (row.password_expired===0 || row.password_expired===1 || row.password_expired===null) ? {passwordExpired:row.password_expired===1} : {}),
      ...(row.hide_change_password!==undefined ? {hideChangePassword:!!row.hide_change_password} : {}),
      ...(users && row.name!==undefined ? {fullName:row.name===null ? '' : String(row.name)} : {}),
      ...users && (row.req_2fa || !noNativeOtp(row)) ? {factor:row.req_2fa ? noNativeOtp(row) ? 'required' : 'both' : 'enrolled'} : {},
      ...users && (row.is_gsign_default || row.is_ms_sign_default || row.is_shib_default || row.gsign_emails || row.ms_sign_emails)
        ? {signIn:[...row.is_gsign_default || row.gsign_emails ? ['Google' as const] : [],
          ...row.is_ms_sign_default || row.ms_sign_emails ? ['Microsoft' as const] : [],
          ...row.is_shib_default ? ['REMOTE_USER' as const] : []]} : {},
      login,id,name:String((users ? row.username : row.name)??''),group,
      email:users && row.email ? String(row.email) : null,
      enabled:!row.blocked,administrator:row.is_admin===1,
      captureRules:capture.success ? capture.data : 0,
      auditMode:audit.success ? audit.data : 0,
      // A personal administrator is edited like any profile. A group flag and a flag hidden behind a group are not.
      protected:!audit.success || !capture.success || unusual || external || locked.has(id) ||
        (!!row.is_admin && (!users || group!==null || row.is_admin!==1)),
      grants:nativeGrantKeys.filter(name=>row[name]===1) }
  })
}

async function privileges(db:Kysely<Schema>,stockSensorKey=false) {
  const meta=(await sql<Privilege>`select c.table_name as source,c.column_name as col,c.privileges as actions,
    c.character_set_name as encoding,c.character_maximum_length as capacity,info.engine as engine,
    (info.engine='InnoDB' and ${deletePrivilege()}) may_remove
    from information_schema.columns c join information_schema.tables info
    on c.table_schema=info.table_schema and c.table_name=info.table_name
    where c.table_schema=database() and (c.table_name in ('users','groups','cdr_proxy','users_sensors','groups_sensors','sensors')
      or (c.table_name='cdr' and c.column_name='vlan' and c.data_type in ('smallint','mediumint','int','bigint')))
    order by c.table_name,c.ordinal_position`.execute(db)).rows
  const bindings=await bindingAccess(db,meta,stockSensorKey)
  const columns = (kind:'user'|'group') => meta.filter(row=>row.source===tables[kind])
  const vlanReadable=meta.some(row=>row.source==='cdr' && row.col==='vlan' && row.actions.split(',').includes('select'))
  const proxyReadable=['cdr_id','calldate','dst'].every(col=>meta.some(row=>
    row.source==='cdr_proxy' && row.col.toLowerCase()===col && row.actions.split(',').includes('select')))
  const rights = (kind:'user'|'group')=>{
    const writable = [...stockGrants,'blocked',...(kind==='user'?['username','email','id_group','password']:['name'])]
    const rows=columns(kind)
    const allowed=(names:string[],action:string)=>names.every(name=>rows.some(row=>row.col===name && row.actions.split(',').includes(action)))
    const complete=allowed(stockGrants,'select')
    const login=(action:string)=>loginKeys.filter(k=>allowed([k],'select') && allowed([k],action))
    const headerRights=(action:string)=>headerSources.filter(source=>{
      const field='custom_headers_'+source
      return allowed([field],'select') && allowed([field],action) && Number(rows.find(r=>r.col===field)?.capacity)>=16384
    })
    const restrictions=(action:string)=>allowed(Object.values(restrictionColumns),'select') ?
      restrictionKeys.filter(k=>allowed([restrictionColumns[k]],action) && (k!=='proxy' || proxyReadable) &&
        (k!=='vlans' || vlanReadable)) : []
    const reason=rows.find(r=>r.col==='blocked_reason')
    const addresses=rows.find(r=>r.col==='enable_login_ip')
    const display=rows.find(r=>r.col==='name')
    const status=(action:string)=>({
      require2fa:kind==='user' && allowed(['req_2fa'],'select') && allowed(['req_2fa'],action),
      fullName:kind==='user' && !!display && Number(display.capacity)>=256 &&
        ['latin1','utf8','utf8mb3','utf8mb4'].includes(display.encoding??'') &&
        allowed(['name'],'select') && allowed(['name'],action),
      loginIps:!!addresses && Number(addresses.capacity)>=1024 &&
        allowed(['enable_login_ip'],'select') && allowed(['enable_login_ip'],action),
      blockedReason:!!reason && Number(reason.capacity)>=1024 &&
        ['latin1','utf8','utf8mb3','utf8mb4'].includes(reason.encoding??'') &&
        allowed(['blocked_reason'],'select') && allowed(['blocked_reason'],action),
      passwordExpired:kind==='user' && allowed(['password_expired'],'select') && allowed(['password_expired'],action),
    })
    return { complete, remove:complete && rows.some(r=>r.may_remove===1), bindings:bindings?.[kind]??null, restrictionEdit:restrictions('update'), restrictionCreate:restrictions('insert'),
      headerEdit:headerRights('update'), headerCreate:headerRights('insert'),
      latin1Reason:reason?.encoding==='latin1',latin1Name:kind==='user' && display?.encoding==='latin1',statusEdit:status('update'),statusCreate:status('insert'),
      loginEdit:login('update'), loginCreate:login('insert'), edit:complete && allowed(writable,'update'),
      create:complete && allowed([...writable,'is_admin',...rows.filter(row=>row.col.startsWith('can_')).map(row=>row.col)],'insert'),
      adminCreate:kind==='user', adminEdit:kind==='user' && allowed(['is_admin'],'update'),
      otpRemove:kind==='user' && allowed(['secret'],'update') }
  }
  return {columns,rights,bindings}
}

async function snapshot(db:Kysely<Schema>, actor:ServerIdentity, ip:string,
  access:Awaited<ReturnType<typeof privileges>>,change?:NativeUpdate) {
  const {columns,rights}=access
  const readable=(kind:'user'|'group')=>[
    ...(rights(kind).complete ? stockGrants : []),
    ...[...loginKeys,...Object.values(restrictionColumns),'custom_headers_cdr','custom_headers_message','enable_login_ip','blocked_reason','hide_change_password',...(kind==='user'?['password_expired']:[])].filter(key=>columns(kind).some(c=>c.col===key && c.actions.split(',').includes('select'))),
  ]
  // FOR UPDATE needs extra MySQL privileges. Lock the edited table only
  // after verifying that it can be written. SELECT-only clients can use
  // shared locks on related profiles and must receive 403 for attempts.
  const shared = change ? sql`lock in share mode` : sql``
  const lock = (kind:NativeUpdate['kind']) =>
    change?.kind===kind && change.id ? sql`for update` : shared
  const users=(await sql<NativePolicy>`select ${fields([...common,...userFields,...readable('user')])}, coalesce(octet_length(secret)>0,0) as hasOtp from users order by id limit 501 ${lock('user')}`.execute(db)).rows
  const groups=(await sql<NativePolicy>`select ${fields([...common,...readable('group')])} from ${sql.table('groups')} order by id limit 501 ${lock('group')}`.execute(db)).rows
  if(users.length>500 || groups.length>500) refuse(413)
  const links=(await sql<{id_user:number,id_group:number}>`select id_user,id_group from user_groups order by id_user,id_group ${shared}`.execute(db)).rows
  const settings=(await sql<NativePolicy>`select ${fields(policyFields)} from users_settings ${shared}`.execute(db)).rows
  const current=nativeSession(await readNativeProfile(db,actor.name),ip)?.identity
  if(!current || current.id!==actor.id || !nativeAdministrator(current)) refuse(403)
  const members=nativeEntries(users,true,new Set(links.map(link=>link.id_user)))
  // By the owner's decision an administrator cannot edit, demote, block or delete their own profile here.
  for(const member of members) if('gui:'+member.id===actor.id) member.protected=true
  const protectedGroups=new Set(links.map(link=>link.id_group))
  for (const member of members) if(member.group && member.protected) protectedGroups.add(member.group)
  const teams=nativeEntries(groups,false,protectedGroups)
  const catalog=await nativeHeaderCatalog(db,!!change)
  for(const [entries,source] of [[members,users],[teams,groups]] as const) {
    for(const [i,entry] of entries.entries()) {
      entry.headerRules={}
      for(const kind of headerSources) {
        const value=source[i]!['custom_headers_'+kind]
        if(value!==undefined) entry.headerRules[kind]=parseHeaders(value,catalog[kind])
      }
    }
  }
  for(const member of members) {
    if(member.group===null) continue
    const group=teams.find(row=>row.id===member.group)
    if(!group || group.protected) member.protected=true
    if(group) {
      member.grants=group.grants
      member.captureRules=group.captureRules
    }
  }
  const sensorCatalog=await readBindings(db,access.bindings,members,teams,!!change)
  const revision = createHmac('sha256',key).update(JSON.stringify([users,groups,links,settings,catalog,
    sensorCatalog,members.map(m=>m.bindings),teams.map(t=>t.bindings)])).digest('hex')
  const group=rights('group'), user=rights('user')
  if(!group.complete) user.complete=user.create=user.edit=false
  user.adminCreate&&=user.create
  user.adminEdit&&=user.edit
  user.otpRemove&&=user.edit
  // Do not let the editor activate a policy that this connection cannot enforce.
  const history=await historyRights(db)
  const lockAvailable=await nativeLockWritable(db)
  const supported=(k:typeof loginKeys[number])=>k==='max_bad_login_attempt' ? lockAvailable :
    k!=='password_expiration_days' || (history.renew && history.readable)
  for(const entry of [user,group]) {
    entry.loginEdit=entry.edit ? entry.loginEdit.filter(supported) : []
    entry.loginCreate=entry.create ? entry.loginCreate.filter(supported) : []
  }
  user.statusEdit.passwordExpired &&= history.renew
  user.statusCreate.passwordExpired &&= history.renew
  const canUnblock=lockAvailable
  const directory:NativeDirectory={headerCatalog:catalog,sensorCatalog,canUnblock,users:members,groups:teams,revision,rights:{user,group}}
  return { directory, columns, settings }
}

export function nativeDirectory(db:Kysely<Schema>,actor:ServerIdentity,ip:string,change?:NativeUpdate,agent='') {
  if(!nativeAdministrator(actor)) refuse(403)
  return db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
    const access=await privileges(trx,actor.stockSensorKey)
    const removing=change && 'action' in change && change.action!=='unblock'
    if(change && 'action' in change && change.action==='unblock') {
      if(!await nativeLockWritable(trx)) refuse(403)
    } else if(change && (!access.rights(change.kind)[removing?'remove':change.id?'edit':'create'] ||
      (change.kind==='user' && !access.rights('group').complete))) refuse(403)
    const {directory,columns,settings}=await snapshot(trx,actor,ip,access,change)
    if(!change) return {directory,changedId:undefined}
    const {id,kind}=change
    if(change.revision!==directory.revision) refuse(409)
    const rows=directory[tables[kind]]
    const target=rows.find(row=>row.id===id)
    // Unblocking another administrator never authorizes other profile edits.
    const unlockAdmin='action' in change && change.action==='unblock' && kind==='user' &&
      target?.administrator && actor.id!=='gui:'+id
    if(id && (!target || (target.protected && !unlockAdmin))) refuse(403)
    if('action' in change) {
      if(change.action!=='unblock') {
        const removal=await inspectRemoval(trx,actor.id,directory,change)
        if(change.action==='prepareDelete') return {directory:{...directory,removal},changedId:String(id)}
        return {directory:(await snapshot(trx,actor,ip,access)).directory,changedId:String(id)}
      }
      if(!directory.canUnblock || !target ||
        (target.group!==null && !directory.groups.some(g=>g.id===target.group && g.enabled))) refuse(403)
      if(target.enabled) refuse(409)
      // Only the list action starts a new counter in the original GUI.
      const result=await sql`update users set blocked=0,blocked_reason=null where id=${change.id} and blocked=1`.execute(trx)
      if(result.numAffectedRows!==BigInt(1)) refuse(409)
      await sql`insert into users_history(user_id,time,type,addr,user_agent,bad_login_reason)
        values(${change.id},utc_timestamp(),'unblock',${ip},${agent.slice(0,1024)},'none')
        on duplicate key update repeat_counter=coalesce(repeat_counter,1)+1`.execute(trx)
      return {directory:(await snapshot(trx,actor,ip,access)).directory,changedId:String(change.id)}
    }
    const {name}=change
    if(!id && rows.length>=500) refuse(413)
    const table=sql.table(tables[kind])
    const label=sql.ref(kind==='user'?'username':'name')
    const duplicate=await sql`select id from ${table} where ${label}=${name} and id<>${id??0} limit 1 lock in share mode`.execute(trx)
    if(duplicate.rows.length) refuse(409)
    const values:Record<string,string|number|null>={blocked:change.enabled?0:1}
    let rekeyed:Buffer|null=null
    const rights=directory.rights[kind]
    const status=rights[id?'statusEdit':'statusCreate']
    if(change.headerRules) {
      for(const source of headerSources) {
        const rows=change.headerRules[source]
        if(!rows) continue
        const options=directory.headerCatalog[source]
        if(!rights[id?'headerEdit':'headerCreate'].includes(source) || (target && !target.headerRules?.[source])) refuse(403)
        if(!options.length || rows.some(row=>!options.some(field=>field.key===row.key))) refuse(400)
        values['custom_headers_'+source]=encodeHeaders(rows)
      }
    }
    if(change.restrictions) {
      // Never replace an unsupported rule with an apparently empty draft.
      if(target && !target.restrictions) refuse(403)
      const writable=rights[id?'restrictionEdit':'restrictionCreate']
      for(const field of restrictionKeys) {
        const value=change.restrictions[field]
        if(value===undefined) continue
        if(!writable.includes(field)) refuse(403)
        if(field==='proxy') values.ip_with_proxy=value?'1':'0'
        else if(field==='combine') values.ip_number_domain_or=value==='any'?1:0
        else values[restrictionColumns[field]]=String(value) || null
      }
    }
    if(change.loginIps!==undefined) {
      if(!status.loginIps) refuse(403)
      values.enable_login_ip=change.loginIps || null
    }
    if(change.blockedReason!==undefined) {
      if(!status.blockedReason) refuse(403)
      if(!reasonFits(change.blockedReason,rights.latin1Reason)) refuse(400)
      values.blocked_reason=change.blockedReason || null
    }
    if(change.login) {
      const writable=directory.rights[kind][id?'loginEdit':'loginCreate']
      for(const field of loginKeys) {
        const value=change.login[field]
        if(value===undefined) continue
        if(!writable.includes(field) || (target && target.login[field]===undefined)) refuse(403)
        // The stock form writes zero when an explicit value is cleared.
        values[field]=value??0
      }
    }
    // Stock defaults include is_admin and several media permissions. A new
    // account must never acquire unchecked grants from MySQL defaults.
    const admin=adminFlag(change,target,rights[id?'adminEdit':'adminCreate'])
    if(admin!==undefined) values.is_admin=admin
    if(change.kind==='user' && change.administrator && id) {
      // These stock switches are not part of this form, yet each of them keeps a profile from full rights.
      const limits=['simple_cdr','no_rtp','hide_cdr_groups','anon_pcap_download'].filter(name=>columns(kind).some(c=>c.col===name))
      if(limits.some(name=>!columns(kind).find(c=>c.col===name)!.actions.split(',').includes('select'))) refuse(403)
      const row=limits.length ? (await sql<Record<string,unknown>>`select ${fields(limits)} from users where id=${id}`.execute(trx)).rows[0] : {}
      if(!row || limits.some(name=>Number(row[name]??0)!==0)) refuse(422)
    }
    if(!id) {
      for(const field of columns(kind)) if(/^can_[a-z0-9_]+$/.test(field.col)) values[field.col]=0
    }
    // Opening an inherited profile and changing only its email must not
    // rewrite legacy personal checkboxes hidden by the official form.
    if(change.kind==='group' || change.group===null) {
      values.can_audit=change.auditMode
      values.can_capture_rules=change.captureRules
      for(const grant of nativeGrantKeys) values[grant]=change.grants.includes(grant)?1:0
    }
    if(change.kind==='user'){
      if(change.group!==null && !directory.groups.some(g=>g.id===change.group && (g.enabled || target?.group===g.id) && !g.protected)) refuse(403)
      if(change.passwordExpired!==undefined) {
        const policy=change.group===null ? target : directory.groups.find(g=>g.id===change.group)
        if(!status.passwordExpired || (target && target.passwordExpired===undefined) ||
          (change.passwordExpired && policy?.hideChangePassword)) refuse(403)
        values.password_expired=change.passwordExpired?1:0
      }
      values.username=name
      if(change.require2fa!==undefined) {
        if(!status.require2fa) refuse(403)
        values.req_2fa=change.require2fa?1:0
      }
      const keyed=target?.factor==='enrolled' || target?.factor==='both'
      if(change.removeOtp) {
        // Stock "Remove current secret" leaves an empty string.
        if(!keyed || !rights.otpRemove) refuse(403)
        values.secret=''
      } else if(target && keyed && name!==target.name) {
        // The stored key depends on the login. The stock form damages it on a rename,
        // here it is stored again for the new login or the rename is refused.
        if(!rights.otpRemove) refuse(403)
        const row=(await sql<{encoded:string|null}>`select hex(secret) as encoded from users where id=${id}`.execute(trx)).rows[0]
        const text=typeof row?.encoded==='string' ? nativeOtpText(Buffer.from(row.encoded,'hex'),target.name) : null
        rekeyed=text ? nativeOtpStored(text,name) : null
        if(!rekeyed) refuse(424)
      }
      const shown=displayName(change,!!id,status.fullName,rights.latin1Name)
      if(shown!==undefined) values.name=shown
      values.email=change.email
      values.id_group=change.group
      if(change.password){
        if(!nativePasswordValid(change.password,settings)) refuse(400)
        values.password=createHash('sha256').update(change.password,'utf8').digest('hex')
      }
    } else values.name=name
    const plan=planBindings(change,target,directory)
    if(rekeyed && id) await sql`update users set secret=unhex(${rekeyed.toString('hex')}) where id=${id}`.execute(trx)
    const result = await (id
      ? sql`update ${table} set ${sql.join(Object.entries(values).map(([field,val])=>sql`${sql.ref(field)}=${val}`))} where id=${id}`
      : sql`insert into ${table} (${fields(Object.keys(values))}) values (${sql.join(Object.values(values))})`).execute(trx)
    const changedId=Number(id??result.insertId)
    if(plan) await writeBindings(trx,kind,changedId,plan)
    const after=(await snapshot(trx,actor,ip,access)).directory
    if(plan && !after[tables[kind]].find(row=>row.id===changedId)?.bindings) refuse(409)
    return {directory:after,changedId:String(changedId)}
  }).catch((error:unknown)=>{
    if(isError(error)) throw error
    // mysql2 errors can include the full statement and sensitive values.
    refuse(503)
  })
}
