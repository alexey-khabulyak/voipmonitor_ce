import { deletePrivilege } from './native-privileges.ts'
import { createHmac,randomBytes } from 'node:crypto'
import { createError } from 'h3'
import { sql,type Kysely } from 'kysely'
import type { NativeDirectory,NativeEntry,NativeRemoval,RemovalPlan } from '../../shared/nativeAccess.ts'
import type { Schema } from './db.ts'

const key=randomBytes(32)
const tables={user:'users',group:'groups'} as const
const dependencies={
  group:{
    users:['id_group'],user_groups:['id_group'],groups_sensors:['group_id'],
    alerts_users_groups:['group_id'],daily_reports_users_groups:['group_id'],
  },
  user:{
    alerts_groups_mute:['created_uid'],alerts_mute:['created_uid'],alerts_users_groups:['user_id'],
    alerts:['owner_uid'],audit_log:['uid'],cdr_note:['changed_uid','created_uid'],
    custom_config:['user_id'],daily_reports_users_groups:['user_id'],daily_reports:['owner_uid'],
    tracker_category_user:['changed_uid','created_uid','user_uid'],tracker_change_log:['changed_uid'],
    tracker_ticket_relation_cdr:['created_uid'],tracker_ticket_comment:['changed_uid','created_uid'],
    tracker_ticket:['assigned_uid','changed_uid','created_uid'],users_history:['user_id'],
    users_sensors:['user_id'],user_selections:['id_user'],user_groups:['id_user'],
  },
}
type Kind=keyof typeof tables
type Link={child:string,col:string,fkRule:string,parentCol:string,childSchema:string,currentSchema:string}
function refuse(statusCode:number):never {throw createError({statusCode,statusMessage:'Profile removal rejected'})}

export function checkedTarget(directory:NativeDirectory,actor:string,request:NativeRemoval) {
  const {kind,id}=request
  const row=directory[tables[kind]].find(r=>r.id===id)
  if(!directory.rights[kind].remove || !row || row.protected || (kind==='group' && row.administrator) || !row.name ||
    kind==='user' && (actor==='gui:'+id || row.name.toLowerCase()==='admin')) refuse(403)
  return row
}

// Do not guess what an unknown ON DELETE action might remove. LIKE copies
// without stock keys, other versions and partial metadata are read-only.
export function knownLinks(kind:Kind,links:Link[]) {
  const expected=new Map<string,string>()
  for(const [table,cols] of Object.entries(dependencies[kind])) {
    const restrict=table==='users'||table==='cdr_note'||table==='alerts'||table==='daily_reports'||
      table==='audit_log'||table.startsWith('tracker_')
    for(const col of cols) expected.set(table+'.'+col,restrict?'RESTRICT':'CASCADE')
  }
  return links.every(row=>{
    const ref=row.child+'.'+row.col
    return row.currentSchema===row.childSchema && row.parentCol==='id' &&
      expected.get(ref)===row.fkRule && expected.delete(ref)
  }) && expected.size===0
}

async function deleteGrant(db:Kysely<Schema>,name:string) {
  return (await sql`select 1 where ${deletePrivilege(name)}`.execute(db)).rows.length===1
}

// Removing an owner must never silently purge report archives, delivery
// settings or linked alerts. Offer bulk removal only for standalone rows.
const related={
  alerts:['alerts_fraud','alerts_groups','alerts_groups_last','alerts_groups_mute','alerts_mute',
    'alerts_reg_filters','alerts_sended','alerts_telegram_chats','alerts_trends','alerts_users_groups'],
  daily_reports:['daily_reports_cdr_trends_3d_charts','daily_reports_charts','daily_reports_sended',
    'daily_reports_telegram_chats','daily_reports_users_groups'],
}
async function standalone(db:Kysely<Schema>,table:keyof typeof related,rows:Owned[]) {
  if(!await deleteGrant(db,table)) return false
  const children=await sql<{child:string}>`select table_name as child from information_schema.key_column_usage
    where table_schema=database() and referenced_table_schema=database() and referenced_table_name=${table}
      and referenced_column_name='id' and column_name=${table+'_id'}`.execute(db)
  if(children.rows.length!==related[table].length || !related[table].every(name=>children.rows.some(r=>r.child===name))) return false
  for(const name of related[table]) {
    const linked=await sql`select 1 from ${sql.table(name)} where ${sql.ref(table+'_id')} in
      (${sql.join(rows.map(row=>row.id))}) limit 1 lock in share mode`.execute(db)
    if(linked.rows.length) return false
  }
  return true
}

async function verifyLinks(db:Kysely<Schema>,kind:Kind) {
  const links=await sql<Link>`select k.table_schema childSchema,database() currentSchema,k.table_name child,
      k.column_name col,k.referenced_column_name parentCol,r.delete_rule as fkRule
    from information_schema.key_column_usage k join information_schema.referential_constraints r
      using(constraint_schema,constraint_name,table_name)
    where k.referenced_table_schema=database() and k.referenced_table_name=${tables[kind]}`.execute(db)
  if(!knownLinks(kind,links.rows)) refuse(403)
}

const labels:Record<string,string>={
  users:'Участники группы',user_groups:'Дополнительные членства',users_history:'История входов',
  users_sensors:'Привязки сенсоров',groups_sensors:'Привязки сенсоров',custom_config:'Личные настройки и шаблоны',
  alerts_users_groups:'Доступ к оповещениям',daily_reports_users_groups:'Доступ к отчётам',
  alerts_mute:'Отключённые уведомления',alerts_groups_mute:'Отключённые уведомления',
  user_selections:'Выборки',audit_log:'Журнал аудита',cdr_note:'Заметки CDR',
}
const cascade=new Set(['users_history','users_sensors','groups_sensors','custom_config'])
type Owned={id:number,description:string|null,disabled:number,customId:number|null}
export async function inspectRemoval(db:Kysely<Schema>,actor:string,directory:NativeDirectory,request:NativeRemoval) {
  const target=checkedTarget(directory,actor,request)
  const {kind,id}=request
  await verifyLinks(db,kind)
  let audit=0,notes=0
  const counts:Record<string,number>={}
  const blocked=new Set<string>()
  const owned:Record<'alerts'|'daily_reports',Owned[]>={alerts:[],daily_reports:[]}
  const record=(label:string,total:number,allowed=false)=>{
    if(!total) return
    counts[label]=(counts[label]??0)+total
    if(!allowed) blocked.add(label)
  }
  // Acquire shared next-key locks also on empty ranges. A dependency may
  // have been added since the preview, including on non-FK sharing lists.
  for(const [table,cols] of Object.entries(dependencies[kind])) {
    if(table==='alerts'||table==='daily_reports') {
      const result=await sql<Owned>`select id,left(descr,160) description,disable as disabled,owner_uid_custom_login customId
        from ${sql.table(table)} where owner_uid=${id} order by id limit 101 lock in share mode`.execute(db)
      if(result.rows.length>100) refuse(413)
      owned[table]=result.rows
      continue
    }
    const predicate=sql.join(cols.map((c:string)=>sql`${sql.ref(c)}=${id}`),sql` or `)
    const result=await sql<{total:number}>`select count(*) as total from ${sql.table(table)}
      where ${predicate} lock in share mode`.execute(db)
    const n=Number(result.rows[0]!.total)
    if(table==='audit_log' && n && await deleteGrant(db,table)) audit=n
    if(table==='cdr_note' && n) {
      const writable=await sql`select column_name from information_schema.columns where table_schema=database()
        and table_name='cdr_note' and column_name in ('created_uid','changed_uid') and find_in_set('update',privileges)`.execute(db)
      if(writable.rows.length===2) notes=n
    }
    record(labels[table]??'Тикеты',n,cascade.has(table)||table==='audit_log'&&!!audit||table==='cdr_note'&&!!notes)
  }
  const sharing=kind==='group'?sql`group_ids`:sql`user_ids`
  const shares=await sql`select id from custom_config where
    ${sharing} regexp ${'(^|[^0-9])'+id+'([^0-9]|$)'}
    ${kind==='user'?sql`or (user_id=${id} and (priv is null or priv<>1 or user_id_custom_login is not null
      or user_ids is not null or group_ids is not null or user_ids_edit is not null or group_ids_edit is not null))`:sql``}
    limit 1 lock in share mode`.execute(db)
  if(shares.rows.length) blocked.add('Общие настройки или шаблоны')
  if(kind==='user') {
    const sessions=await sql`select username from api_sessions where username=${target.name} limit 1 lock in share mode`.execute(db)
    if(sessions.rows.length) blocked.add('Сеансы API')
  }
  let transfer=true,erase=true
  for(const name of ['alerts','daily_reports'] as const) {
    const rows=owned[name]
    if(!rows.length) continue
    if(rows.some(r=>r.disabled!==1 || r.customId!==null)) blocked.add('Активные или внешние оповещения и отчёты')
    const grant=await sql`select column_name from information_schema.columns where table_schema=database()
      and table_name=${name} and column_name='owner_uid' and find_in_set('update',privileges)`.execute(db)
    transfer &&= grant.rows.length===1
    erase &&= await standalone(db,name,rows)
  }
  if(!transfer && !erase) blocked.add('Недостаточно прав для передачи')
  const title=(row:Owned)=>'#'+row.id+' '+(row.description??'')
  const blockers=[...blocked]
  const confirmation=createHmac('sha256',key).update(JSON.stringify([actor,directory.revision,kind,id,counts,blockers,owned,transfer,erase])).digest('hex')
  const plan:RemovalPlan={id,kind,counts,blockers,transfer,erase,confirmation,alerts:owned.alerts.map(title),reports:owned.daily_reports.map(title)}
  if(request.action==='prepareDelete') return plan
  if(request.confirmation!==confirmation || blockers.length) refuse(409)
  const recipient=transferRecipient(directory,plan,request.reassign,request.disposition)
  for(const [name,rows] of Object.entries(owned)) {
    if(!rows.length) continue
    // Original DELETE only moves the numeric owner, preserving owner_name.
    const action=request.disposition==='erase'?sql`delete from ${sql.table(name)}`:
      sql`update ${sql.table(name)} set owner_uid=${recipient?.id??null}`
    const changed=await sql`${action} where owner_uid=${id} and owner_uid_custom_login is null and disable=1`.execute(db)
    if(Number(changed.numAffectedRows)!==rows.length) refuse(409)
  }
  if(notes) {
    const result=await sql`update cdr_note set created_uid=if(created_uid=${id},null,created_uid),
      changed_uid=if(changed_uid=${id},null,changed_uid) where created_uid=${id} or changed_uid=${id}`.execute(db)
    if(Number(result.numAffectedRows)!==notes) refuse(409)
  }
  if(audit) {
    const result=await sql`delete from audit_log where uid=${id}`.execute(db)
    if(Number(result.numAffectedRows)!==audit) refuse(409)
  }
  // The stock GUI deletes another administrator like any user. A group flag stays out of reach.
  const guard=kind==='group' ? sql`and coalesce(is_admin,0)=0` : sql``
  const result=await sql`delete from ${sql.table(tables[kind])} where id=${id} ${guard}`.execute(db)
  if(result.numAffectedRows!==1n) refuse(409)
  return plan
}

export function transferRecipient(directory:NativeDirectory,plan:RemovalPlan,id?:number,disposition?:'unassign'|'erase'):NativeEntry|undefined {
  if(!plan.alerts.length && !plan.reports.length) {
    if(id!==undefined || disposition) refuse(409)
    return
  }
  if(plan.kind!=='user') refuse(409)
  if(disposition) {
    if(id!==undefined || !(disposition==='erase'?plan.erase:plan.transfer)) refuse(409)
    return
  }
  if(!plan.transfer) refuse(409)
  const recipient=directory.users.find(u=>u.id===id)
  if(plan.kind!=='user'||id===plan.id||!recipient||recipient.protected||!recipient.enabled||
    (recipient.group!==null&&!directory.groups.some(g=>g.id===recipient.group && g.enabled && !g.protected))) refuse(409)
  return recipient
}
