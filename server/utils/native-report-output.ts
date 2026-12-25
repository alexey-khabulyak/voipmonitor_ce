import { createHash } from 'node:crypto'
import { createError, isError } from 'h3'
import { sql, type Kysely } from 'kysely'
import type { Identity } from '../../shared/access.ts'
import { outputColumns, outputOptions, outputPatch, type OutputValues, type OutputChange,
  type ReportOutput } from '../../shared/nativeReportOutput.ts'
import { editableDisabledReport } from './native-report-scope.ts'
import type { Schema } from './db.ts'

function fail(statusCode:400|403|409|503):never {
  throw createError({statusCode,statusMessage:'Report output unavailable'})
}

export function outputEdits(before:ReportOutput, change:OutputChange) {
  if (change.revision!==before.revision) fail(409)
  const next={...before.values,...change.patch}
  const patch=outputPatch(before.values,next)
  const keys=outputColumns.filter(key=>Object.hasOwn(change.patch,key))
  if (keys.some(key=>!before.fields.includes(key))) fail(403)
  if (keys.some(key=>!Object.hasOwn(patch,key))) fail(400)
  return keys.map(key=>({key,value:next[key]}))
}

type Row=OutputValues & {report_type:number,owner_uid:number|null,private:number|null,
  cdr_sum_type:string|null,at_or_every:string|null}

export async function nativeReportOutput(db:Kysely<Schema>, actor:Identity, id:number, change?:OutputChange) {
  const uid=Number(actor.id.match(/^gui:([1-9]\d{0,9})$/)?.[1])
  const policy=actor.nativeActions?.reportOutput
  if (!uid || actor.provider!=='voipmonitor' || actor.pending || actor.numberMask ||
      !actor.nativeActions?.reportDefinitions || !policy?.fields.length) fail(403)
  const allowed=editableDisabledReport(id,uid,actor)
  try {
    return await db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
      const row=(await sql<Row>`select r.report_type,r.owner_uid,r.private,
          ${policy.summary ? sql`r.cdr_sum_type` : sql`null as cdr_sum_type`},
          ${policy.interval ? sql`r.at_or_every` : sql`null as at_or_every`},
          ${sql.join(policy.columns.map(key=>sql.ref('r.'+key)))}
        from daily_reports r where ${allowed} ${change ? sql`for update` : sql``}`.execute(trx)).rows[0]
      if (!row) fail(403)
      const type=row.report_type
      const {columns,fields}=outputOptions(policy,type,row.cdr_sum_type,row.at_or_every,row.cdr_report_in_attachment ?? null)
      if (!fields.length) fail(403)
      const revision=createHash('sha256').update(JSON.stringify([id,uid,row])).digest('hex')
      const values:OutputValues=Object.fromEntries(columns.map(key=>[key,row[key]]))
      for (const key of ['send_if','disable_hyperlinks','add_note2email','cdr_report_in_attachment'] as const) {
        if (key in values) values[key] ??= 0
      }
      if ('note' in values) values.note ||= null
      if ('csv_attachment_format' in values) values.csv_attachment_format ||= 'csv_plain'
      const data:ReportOutput={revision,type,values,fields}
      if (!change) return data
      const edits=outputEdits(data,change)
      const assignments=edits.map(({key,value})=>sql`${sql.ref(key)}=${value}`)
      const result=await sql`update daily_reports as r set ${sql.join(assignments)} where ${allowed}`.execute(trx)
      if (result.numAffectedRows!==BigInt(1)) fail(409)
      return {ok:true}
    })
  } catch (error) {
    if (isError(error)) throw error
    fail(503)
  }
}
