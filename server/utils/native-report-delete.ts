import { profileAllows } from './native-admin.ts'
import { createHash } from 'node:crypto'
import { createError, isError } from 'h3'
import { sql, type Kysely } from 'kysely'
import type { Schema } from './db.ts'
import type { Identity } from '../../shared/access.ts'
import type { ReportDelete } from '../../shared/nativeReports.ts'
import { reportAccess, scheduleEligible } from './native-report-scope.ts'

const charts=['daily_reports_charts','daily_reports_cdr_trends_3d_charts']
const dependent=[...charts,'daily_reports_sended']
const direct=['daily_reports',...dependent]
const cascades=['daily_reports_users_groups','daily_reports_telegram_chats','daily_reports_cdr','daily_reports_message']

// Only enable destructive operations on a transactional schema with the
// stock foreign keys. A partial database dump can lack the cascades.
export async function canDeleteReports(db:Kysely<Schema>) {
  const mine=sql`grantee=concat(quote(substring_index(current_user(),'@',1)),'@',quote(substring_index(current_user(),'@',-1)))`
  const tables=[...direct,...cascades,'users','groups']
  const result=await sql`select 1 where
    (select count(*) from information_schema.tables where table_schema=database()
      and engine='InnoDB' and table_name in (${sql.join(tables)}))=${tables.length}
    and (select count(*) from information_schema.columns where table_schema=database()
      and table_name in ('users','groups') and column_name='can_reports_edit' and find_in_set('select',privileges))=2
    and (select count(*) from information_schema.columns where table_schema=database() and find_in_set('select',privileges)
      and ((table_name='daily_reports' and column_name='owner_uid_custom_login')
        or (table_name='daily_reports_sended' and column_name in ('id','daily_reports_id'))))=3
    and (select count(distinct k.table_name) from information_schema.key_column_usage k
      join information_schema.referential_constraints f using(constraint_schema,table_name,constraint_name)
      where k.table_schema=database() and k.referenced_table_schema=database() and k.referenced_column_name='id'
      and ((k.referenced_table_name='daily_reports' and k.column_name='daily_reports_id'
        and ((k.table_name in ('daily_reports_users_groups','daily_reports_telegram_chats') and f.delete_rule='CASCADE')
          or k.table_name in (${sql.join(dependent)})))
        or (k.referenced_table_name='daily_reports_sended' and k.column_name='daily_reports_sended_id'
          and k.table_name in ('daily_reports_cdr','daily_reports_message') and f.delete_rule='CASCADE')))=7
    and (
      (select count(distinct table_name) from information_schema.table_privileges where table_schema=database()
        and table_name in (${sql.join(direct)}) and privilege_type='DELETE' and ${mine})=${direct.length}
      or exists (select 1 from information_schema.schema_privileges
        where table_schema=database() and privilege_type='DELETE' and ${mine})
      or exists (select 1 from information_schema.user_privileges where privilege_type='DELETE' and ${mine})
    )`.execute(db)
  return result.rows.length===1
}

function fail(statusCode:403|409|503):never {
  throw createError({statusCode,statusMessage:'Report deletion unavailable'})
}

export async function nativeReportDelete(db:Kysely<Schema>, actor:Identity, id:number, change?:ReportDelete) {
  const uid=Number(actor.id.match(/^gui:([1-9]\d{0,9})$/)?.[1])
  if (!uid || actor.provider!=='voipmonitor' || actor.pending || actor.numberMask || !actor.nativeActions?.reportDefinitions) fail(403)
  try {
    if (!await canDeleteReports(db)) fail(403)
    return await db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
      const lock=change ? sql`lock in share mode` : sql``
      const allowed=sql`r.id=${id} and ${scheduleEligible()} and ${reportAccess(true,actor)}
        and coalesce(u.blocked,0)=0
        and ${profileAllows('can_reports_edit')}`
      const report=(await sql<{descr:string|null}>`select r.* from daily_reports r
        join users u on u.id=${uid} left join ${sql.table('groups')} g on g.id=u.id_group
        where ${allowed} ${lock}`.execute(trx)).rows[0]
      if (!report) fail(change ? 409 : 403)
      const digest=createHash('sha256').update(JSON.stringify([uid,id,report]))
      for (const table of ['daily_reports_users_groups','daily_reports_telegram_chats',...charts]) {
        const {rows}=await sql`select * from ${sql.table(table)} where daily_reports_id=${id} ${lock}`.execute(trx)
        digest.update(JSON.stringify(rows.map(row=>JSON.stringify(row)).sort()))
      }
      // Never load message bodies, generated attachments or call data.
      const sent=await sql`select id from daily_reports_sended where daily_reports_id=${id} order by id ${lock}`.execute(trx)
      const deliveries=sent.rows.length
      if (deliveries && !actor.nativeActions?.sentReports) fail(403)
      const revision=digest.update(JSON.stringify(sent.rows)).digest('hex')
      if (!change) return {revision,deliveries,name:report.descr}
      if (change.revision!==revision || change.deliveries!==deliveries) fail(409)
      for (const table of dependent) {
        const result=await sql`delete from ${sql.table(table)} where daily_reports_id=${id}`.execute(trx)
        if (table==='daily_reports_sended' && result.numAffectedRows!==BigInt(deliveries)) fail(409)
      }
      const removed=await sql`delete r from daily_reports r join users u on u.id=${uid}
        left join ${sql.table('groups')} g on g.id=u.id_group where ${allowed}`.execute(trx)
      if (removed.numAffectedRows!==BigInt(1)) fail(409)
      return {ok:true}
    })
  } catch (error) {
    if (isError(error)) throw error
    fail(503)
  }
}
