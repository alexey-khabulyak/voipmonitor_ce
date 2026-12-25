import { effectiveAdmin } from './native-admin.ts'
import { createHash } from 'node:crypto'
import { createError, isError } from 'h3'
import { sql, type Kysely } from 'kysely'
import { grantKey, type ReportAccess, type ReportAccessChange, type ReportGrant, type ReportPrincipal } from '../../shared/nativeReports.ts'
import type { Identity } from '../../shared/access.ts'
import type { Schema } from './db.ts'

function fail(statusCode:403|409|503):never {
  throw createError({statusCode,statusMessage:'Report access unavailable'})
}

// DELETE does not appear in COLUMNS.PRIVILEGES. Only count grants belonging
// to this MySQL connection, even if it can inspect other accounts.
export async function writableReportAccess(db:Kysely<Schema>) {
  const mine=sql`grantee=concat(quote(substring_index(current_user(),'@',1)),'@',quote(substring_index(current_user(),'@',-1)))`
  const result=await sql`select 1 where
    (select count(*) from information_schema.tables where table_schema=database() and engine='InnoDB'
      and table_name in ('users','groups','daily_reports','daily_reports_users_groups'))=4
    and (select count(*) from information_schema.columns where table_schema=database()
      and table_name='daily_reports_users_groups' and column_name in ('daily_reports_id','type','user_id','group_id')
      and find_in_set('insert',privileges) and find_in_set('select',privileges))=4
    and (select count(*) from information_schema.columns where table_schema=database()
      and table_name in ('users','groups') and column_name in ('id','name','can_reports_edit')
      and find_in_set('select',privileges))=6
    and exists (
      select 1 from information_schema.table_privileges where table_schema=database()
        and table_name='daily_reports_users_groups' and privilege_type='DELETE' and ${mine}
      union all select 1 from information_schema.schema_privileges
        where table_schema=database() and privilege_type='DELETE' and ${mine}
      union all select 1 from information_schema.user_privileges where privilege_type='DELETE' and ${mine}
    )`.execute(db)
  return result.rows.length===1
}

type Assignment = {type:string|null, user_id:number|null, group_id:number|null}

export function reportGrants(rows:Assignment[]):ReportGrant[] {
  const grants=rows.map(({type,user_id,group_id}):ReportGrant=>{
    if ((type==='user_r'||type==='user_w') && user_id && user_id>0 && group_id===null)
      return {type,id:user_id}
    if ((type==='group_r'||type==='group_w') && group_id && group_id>0 && user_id===null)
      return {type,id:group_id}
    fail(409)
  })
  if (new Set(grants.map(grantKey)).size!==grants.length || grants.length>4000) fail(409)
  return grants
}

export function reportGrantChanges(before:ReportAccess, change:ReportAccessChange) {
  if (before.revision!==change.revision) fail(409)
  const users=new Set(before.users.map(u=>u.id))
  const groups=new Set(before.groups?.map(g=>g.id))
  for (const grant of change.grants)
    if (!(grant.type.startsWith('user_') ? users : groups).has(grant.id)) fail(403)
  const previous=new Set(before.grants.map(grantKey))
  const next=new Set(change.grants.map(grantKey))
  return {
    add:change.grants.filter(g=>!previous.has(grantKey(g))),
    remove:before.grants.filter(g=>!next.has(grantKey(g))),
  }
}

async function updateAssignments(db:Kysely<Schema>, id:number, before:ReportAccess, change:ReportAccessChange) {
  const {add,remove}=reportGrantChanges(before,change)
  // Only modify the visible assignments that changed. Never replace an
  // entire report's ACL with a partial list from a browser.
  for (const type of ['user_r','user_w','group_r','group_w'] as const) {
    const ids=remove.filter(g=>g.type===type).map(g=>g.id)
    if (!ids.length) continue
    const field=sql.ref(type.startsWith('user_')?'user_id':'group_id')
    const result=await sql`delete from daily_reports_users_groups
      where daily_reports_id=${id} and type=${type} and ${field} in (${sql.join(ids)})`.execute(db)
    if (result.numAffectedRows!==BigInt(ids.length)) fail(409)
  }
  if (add.length) {
    const values=add.map(g=>g.type.startsWith('user_')
      ? sql`(${id},${g.type},${g.id},null)` : sql`(${id},${g.type},null,${g.id})`)
    const result=await sql`insert into daily_reports_users_groups (daily_reports_id,type,user_id,group_id)
      values ${sql.join(values)}`.execute(db)
    if (result.numAffectedRows!==BigInt(add.length)) fail(409)
  }
}

export async function nativeReportAccess(db:Kysely<Schema>, actor:Identity, id:number, change?:ReportAccessChange) {
  const uid=Number(actor.id.match(/^gui:([1-9]\d{0,9})$/)?.[1])
  const mode=actor.nativeActions?.reportSharing
  if (!uid || actor.provider!=='voipmonitor' || actor.pending || actor.numberMask ||
    !actor.nativeActions?.reportDefinitions || !mode) fail(403)
  const admin=mode==='admin'
  if (admin && (actor.restricted || !actor.grants.includes('users') || !actor.grants.includes('groups'))) fail(403)
  try {
    return await db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
      if (!await writableReportAccess(trx)) fail(403)
      const lock=change ? sql`lock in share mode` : sql``
      const report=(await sql<{owner_uid:number,id_group:number|null}>`
        select r.owner_uid,u.id_group from daily_reports r
        join users u on u.id=${uid}
        left join ${sql.table('groups')} g on g.id=u.id_group
        where r.id=${id} and r.private=1 and r.owner_uid>0 and coalesce(u.blocked,0)=0
        and ${admin
          ? sql`${effectiveAdmin}`
          : sql`r.owner_uid=u.id and u.id_group>0 and g.can_reports_edit=1`} ${lock}`.execute(trx)).rows[0]
      if (!report) fail(403)
      const assignments=reportGrants((await sql<Assignment>`
        select type,user_id,group_id from daily_reports_users_groups
        where daily_reports_id=${id} order by type,user_id,group_id limit 4001
        ${change ? sql`for update` : sql``}`.execute(trx)).rows)
      const users=(await sql<ReportPrincipal>`
        select id,coalesce(nullif(name,''),username) as name from users
        where id>0 ${admin ? sql`` : sql`and id_group=${report.id_group}`}
        order by name,id limit 2001 ${lock}`.execute(trx)).rows
      const groups=admin ? (await sql<ReportPrincipal>`
        select id,name from ${sql.table('groups')} where id>0 order by name,id limit 2001 ${lock}`.execute(trx)).rows : undefined
      if (users.length>2000 || (groups && groups.length>2000)) fail(409)
      const visible=new Set(users.map(u=>u.id))
      const grants=admin ? assignments : assignments.filter(g=>g.type.startsWith('user_') && visible.has(g.id))
      const revision=createHash('sha256').update(JSON.stringify([id,uid,report,users,groups,grants])).digest('hex')
      const data:ReportAccess={revision,users,groups,grants}
      if (!change) return data
      await updateAssignments(trx,id,data,change)
      return {ok:true}
    })
  } catch (error) {
    if (isError(error)) throw error
    fail(503)
  }
}
