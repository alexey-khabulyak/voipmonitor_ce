import { createHash } from 'node:crypto'
import { createError, isError } from 'h3'
import { sql, type Kysely } from 'kysely'
import type { Identity } from '../../shared/access.ts'
import { scheduleColumns, schedulePatch, validSchedule, type ScheduleValues, type ScheduleChange,
  type ReportSchedule } from '../../shared/nativeReportSchedule.ts'
import type { ReportPrincipal } from '../../shared/nativeReports.ts'
import { editableDisabledReport } from './native-report-scope.ts'
import type { Schema } from './db.ts'

function fail(statusCode:400|403|409|503):never {
  throw createError({statusCode,statusMessage:'Report schedule unavailable'})
}

export function scheduleEdits(before:ReportSchedule, change:ScheduleChange) {
  if (change.revision!==before.revision) fail(409)
  const {type,values,fields,groups}=before
  const next={...values,...change.patch}
  const patch=schedulePatch(type,values,next)
  const keys=scheduleColumns.filter(key=>Object.hasOwn(change.patch,key))
  if (keys.some(key=>!fields.includes(key))) fail(403)
  if (change.patch.cb_email_groups_id && !groups.some(g=>g.id===change.patch.cb_email_groups_id)) fail(403)
  if (!validSchedule(type,next) || keys.some(key=>!Object.hasOwn(patch,key))) fail(400)
  return keys.map(key=>({key,value:next[key]}))
}

type Row=ScheduleValues & {report_type:number,owner_uid:number|null,private:number|null}

export async function nativeReportSchedule(db:Kysely<Schema>, actor:Identity, id:number, change?:ScheduleChange) {
  const uid=Number(actor.id.match(/^gui:([1-9]\d{0,9})$/)?.[1])
  const policy=actor.nativeActions?.reportSchedule
  if (!uid || actor.provider!=='voipmonitor' || actor.pending || actor.numberMask ||
      !actor.nativeActions?.reportDefinitions || !policy?.fields.length) fail(403)
  const allowed=editableDisabledReport(id,uid,actor)
  try {
    return await db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
      const row=(await sql<Row>`select r.report_type,r.owner_uid,r.private,
          ${sql.join(scheduleColumns.map(key=>sql.ref('r.'+key)))}
        from daily_reports r where ${allowed} ${change ? sql`for update` : sql``}`.execute(trx)).rows[0]
      if (!row) fail(403)
      const groups=policy.groups ? (await sql<ReportPrincipal>`
        select id,descr as name from cb_email_groups where id>0 order by descr,id
        ${change ? sql`lock in share mode` : sql``}`.execute(trx)).rows : []
      const revision=createHash('sha256').update(JSON.stringify([id,uid,row,groups])).digest('hex')
      const {report_type:type,owner_uid,private:privacy,...values}=row
      // Older GUI rows can store empty enums, zero IDs and empty addresses.
      values.at_or_every ||= 'at'
      values.report_whole_month ||= null
      values.at_day_of_week ||= null
      values.at_day_of_month ||= null
      values.cb_email_groups_id ||= null
      values.email ||= null
      values.timezone ||= null
      const data:ReportSchedule={revision,type,values,fields:policy.fields,groups}
      if (!change) return data
      const edits=scheduleEdits(data,change)
      const fields=edits.map(({key,value})=>sql`${sql.ref(key)}=${value}`)
      const result=await sql`update daily_reports as r set ${sql.join(fields)} where ${allowed}`.execute(trx)
      if (result.numAffectedRows!==BigInt(1)) fail(409)
      return {ok:true}
    })
  } catch (error) {
    if (isError(error)) throw error
    fail(503)
  }
}
