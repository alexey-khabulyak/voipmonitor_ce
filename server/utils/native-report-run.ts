import { jobFilter,jobGroups,type JobFilter } from './native-job-filter.ts'
import { profileAllows, effectiveAdmin } from './native-admin.ts'
import { createHash } from 'node:crypto'
import { createError, isError } from 'h3'
import { sql, type Kysely } from 'kysely'
import { setTimeout as pause } from 'node:timers/promises'
import type { DeliveryResult } from '../../shared/mail.ts'
import { reportDue,reportSlotSince, type RunInfo, type RunRequest, type RunResult } from '../../shared/nativeReportRun.ts'
import { scheduleColumns, type ScheduleValues } from '../../shared/nativeReportSchedule.ts'
import { executionColumns, previewColumns, reportAccess, previewEligible } from './native-report-scope.ts'
import { dailyChartTemplates } from './native-report-plots.ts'
import { nativeReportPreview } from './native-report-preview.ts'
import { reportPrincipal } from './native-auth.ts'
import { nativeMail, recipients, deliveryPlan } from './native-report-mail.ts'
import { smtpRecipients, sendSmtpMail } from './mail.ts'
import type { Schema } from './db.ts'
import type { ServerIdentity } from './unrestricted.ts'

type Db=Kysely<Schema>
type Job=ScheduleValues & JobFilter & {
  send_pdf?:number|null,pdf_page_orientation?:number|null,
  id:number,owner_uid:number,descr:string|null,disable:number|null,last_run_at:string|null,report_type:number,
  send_if:number|null,cdr_report_in_attachment:number|null,csv_attachment_format:'csv_plain'|'csv_zip'|'ods'|null,
  cdr_report_max_lines_in_body:number|null, supported:number
}
type Packet={mail:Awaited<ReturnType<typeof nativeMail>>,addresses:string[],id:number,day:string,links:string[]}
const columns=[...new Set(['id','descr','report_type','disable','last_run_at','owner_uid','private',
  'cdr_report_in_attachment','csv_attachment_format',...scheduleColumns,...previewColumns])]
const stamp=(time:number)=>new Date(time).toISOString().slice(0,19).replace('T',' ')
function fail(statusCode:403|409|422|503):never {
  throw createError({statusCode,statusMessage:'Report unavailable'})
}
function account(actor:ServerIdentity) {
  const uid=Number(actor.id.match(/^gui:([1-9]\d{0,9})$/)?.[1])
  if (!uid || actor.provider!=='voipmonitor' || actor.pending || actor.numberMask) fail(403)
  return uid
}

export async function archivedReport(db:Db,actor:ServerIdentity,id:number) {
  const uid=account(actor)
  if (!actor.grants.includes('calls') || actor.restricted || actor.scopes?.length || actor.nativeActions?.noRtp || actor.nativeActions?.simpleCdr ||
      !actor.nativeActions?.sentReports || !actor.nativeActions.reportArchive) fail(403)
  const {rows}=await sql<{content:string}>`select s.content from daily_reports_sended s
    join daily_reports r on r.id=s.daily_reports_id join users u on u.id=${uid}
    left join ${sql.table('groups')} g on g.id=u.id_group
    where s.id=${id} and coalesce(u.blocked,0)=0 and length(s.content) between 1 and 4194304
    and ${profileAllows('can_reports_show_sent')}
    and ${reportAccess(false,actor)}`.execute(db)
  if (!rows[0]) fail(403)
  return rows[0]
}

async function settings(trx:Db,actor:ServerIdentity,id:number,action?:RunRequest['action']|'scheduled') {
  const uid=account(actor)
  const rights=actor.nativeActions
  if (!actor.grants.includes('calls') || !rights?.reportDefinitions || !rights.reportPreview?.length || !rights.reportSend) fail(403)
  const toggle=action==='enable' || action==='disable'
  if ((toggle || action==='scheduled') && !rights.reportToggle) fail(403)
  const admin=!actor.restricted && actor.grants.includes('users') && actor.grants.includes('groups')
  const row=(await sql<Job>`select ${sql.join([...new Set([...columns,...executionColumns(actor)])].map(key=>sql.ref('r.'+key)))},
      (${previewEligible(rights.reportPreview,actor)}) as supported
    from daily_reports r join users u on u.id=${uid} left join ${sql.table('groups')} g on g.id=u.id_group
    where r.id=${id} and coalesce(r.owner_uid_custom_login,0)=0 and coalesce(u.blocked,0)=0
      and ${profileAllows('can_reports_edit')}
      and ${reportAccess(toggle,actor)}
      ${toggle ? sql`and (r.owner_uid=u.id ${admin ? sql`or (${effectiveAdmin})` : sql``})` : sql``}
      ${action ? sql`for update` : sql``}`.execute(trx)).rows[0]
  if (!row) fail(403)
  const filter=jobFilter(row,await jobGroups(trx,[row]),'report')
  if (!filter) row.supported=0
  if ((!Number(row.supported) && (row.disable || !rights.reportToggle || (action && action!=='disable')))) fail(403)
  if ((action==='scheduled' || action==='enable') && [1,12].includes(row.report_type) && !rights.reportExecution?.links) fail(403)
  let group:string|null=null
  if (row.cb_email_groups_id && rights.reportExecution?.emailGroups) {
    group=(await sql<{email:string}>`select email from cb_email_groups where id=${row.cb_email_groups_id}
      ${action ? sql`lock in share mode` : sql``}`.execute(trx)).rows[0]?.email ?? null
  }
  const allowed=smtpRecipients()
  const addresses=row.cb_email_groups_id && !group ? [] : action==='scheduled'
    ? deliveryPlan(row.email,group,allowed).addresses : recipients(row.email,group,allowed)
  const chart=[11,113,115].includes(row.report_type)
  const templates=chart && Number(row.supported)
    ? await dailyChartTemplates(trx,id,row.report_type,!!action).catch(()=>null) : null
  if (chart && !templates) {
    if (action && action!=='disable') fail(403)
    row.supported=0
  }
  const revision=createHash('sha256').update(JSON.stringify([uid,row,group,templates,filter?.version])).digest('hex')
  const retryKey=action==='scheduled' ? createHash('sha256').update(JSON.stringify([
    actor,{...row,last_run_at:null},group,templates,filter?.version,addresses])).digest('hex') : undefined
  return {row,addresses,revision,retryKey}
}

export async function inspectReport(db:Db,actor:ServerIdentity,id:number):Promise<RunInfo> {
  const {row,addresses,revision}=await settings(db,actor,id)
  return {revision,recipients:Number(row.supported) ? addresses : [],enabled:!row.disable,ready:!!Number(row.supported) && !!addresses.length}
}

async function prepare(trx:Db,actor:ServerIdentity,row:Job,addresses:string[],now:number):Promise<Packet|RunResult> {
  if (!addresses.length) return {status:'unavailable'}
  const report=await nativeReportPreview(trx,actor,row.id,now,true)
  const match=report.rows.length>0 || !!report.images?.length || !!report.tables?.some(t=>t.lines.length)
  if ((!match && !row.send_if) || (match && row.send_if===1)) return {status:'empty'}
  const format=row.cdr_report_in_attachment ? row.csv_attachment_format || 'csv_plain' : null
  const max=row.cdr_report_max_lines_in_body || null
  const lines=row.report_type===12 && max ? max-max%2 : max
  const mail=await nativeMail(report,row.descr || String(row.id),lines,format,
    row.send_pdf && [11,113,115].includes(row.report_type) ? {landscape:row.pdf_page_orientation===1} : undefined)
  return {mail,addresses,id:row.id,day:report.from.slice(0,10),links:report.links ?? []}
}

// SMTP occurs after the DB transaction. A lost acknowledgement must not cause
// a second delivery. Only successful envelopes belong in the sent archive.
export async function sendEnvelopes(addresses:string[],send:(address:string)=>Promise<DeliveryResult>,
    retry?:()=>Promise<boolean>) {
  const sent:string[]=[],temporary:string[]=[]
  let uncertain=false
  async function attempt(address:string,first:boolean) {
    const result=await send(address)
    if(result.status==='accepted') sent.push(address)
    if(result.status==='unknown') uncertain=true
    if(first && result.status==='temporary') temporary.push(address)
  }
  for(const address of addresses) await attempt(address,true)
  if(temporary.length && retry && await retry().catch(()=>false)) {
    for(const address of temporary) await attempt(address,false)
  }
  return {sent,uncertain}
}

async function deliver(db:Db,packet:Packet|RunResult,scheduled:boolean,retry?:()=>Promise<boolean>):Promise<RunResult> {
  if ('status' in packet) return packet
  const {mail,addresses,id,day,links}=packet
  const {sent,uncertain}=await sendEnvelopes(addresses,address=>sendSmtpMail(address,{
    subject:mail.subject,text:mail.text,html:mail.html,attachments:mail.attachments}),retry)
  if (scheduled && sent.length) {
    try {
      await db.transaction().execute(async trx=>{
        const inserted=await sql`insert into daily_reports_sended (daily_reports_id,day,subject,content,send_time,send_email)
          values (${id},${day},${mail.subject},${mail.archiveHtml},${stamp(Date.now())},${sent.join(',')})`.execute(trx)
        if (!inserted.insertId) fail(503)
        for(let i=0;i<links.length;i+=200) {
          await sql`insert into daily_reports_cdr (daily_reports_sended_id,cdr_id) values
            ${sql.join(links.slice(i,i+200).map(link=>sql`(${String(inserted.insertId)},${link})`))}`.execute(trx)
        }
      })
    } catch { return {status:'unarchived'} }
  }
  return {status:uncertain ? 'unknown' : sent.length===addresses.length ? 'accepted' : sent.length ? 'partial' : 'failed'}
}

export async function runReport(db:Db,actor:ServerIdentity,request:RunRequest,now=Date.now()):Promise<RunResult> {
  const {action,id}=request
  try {
    const packet=await db.transaction().setIsolationLevel('repeatable read').execute(async (trx):Promise<Packet|RunResult>=>{
      const {row,addresses,revision}=await settings(trx,actor,id,action)
      if (request.revision!==revision) fail(409)
      if (action==='send') return prepare(trx,actor,row,addresses,now)
      const enable=action==='enable'
      if (!!row.disable!==enable) fail(409)
      if (enable) {
        if (!addresses.length) return {status:'unavailable'}
        const owner=await reportPrincipal(trx,row.owner_uid)
        if (!owner?.nativeActions?.reportToggle) fail(403)
        if (row.at_or_every!=='every' && (row.at_hour==null || row.at_min==null)) fail(422)
        reportDue(row,now)
        await nativeReportPreview(trx,owner,id,now)
      }
      const result=await sql`update daily_reports set disable=${enable ? 0 : 1} where id=${id}`.execute(trx)
      if (result.numAffectedRows!==BigInt(1)) fail(409)
      return {status:enable ? 'enabled' : 'disabled'}
    })
    return await deliver(db,packet,false)
  } catch (error) {
    if (isError(error)) throw error
    fail(503)
  }
}

async function scheduled(db:Db,id:number,now:number) {
  let expected:string|undefined
  const packet=await db.transaction().setIsolationLevel('repeatable read').execute(async (trx):Promise<Packet|RunResult>=>{
    // Lock before the first snapshot read. Concurrent workers re-check last_run_at.
    const active=(await sql<{owner_uid:number}>`select owner_uid from daily_reports where id=${id}
      and coalesce(disable,0)=0 for update`.execute(trx)).rows[0]
    if (!active) return {status:'empty'}
    const owner=await reportPrincipal(trx,active.owner_uid)
    if (!owner?.nativeActions?.reportToggle) fail(403)
    const {row,addresses,retryKey}=await settings(trx,owner,id,'scheduled')
    expected=retryKey
    if (!reportDue(row,now)) return {status:'empty'}
    const packet=await prepare(trx,owner,row,addresses,now)
    if ('status' in packet && packet.status!=='empty') return packet
    const saved=await sql`update daily_reports set last_run_at=${stamp(now)} where id=${id}`.execute(trx)
    if (saved.numAffectedRows!==BigInt(1)) fail(409)
    return packet
  })
  return deliver(db,packet,true,async()=>{
    // No DB lock is held during the delay or either SMTP attempt.
    await pause(5000)
    return db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
      const active=(await sql<{owner_uid:number}>`select owner_uid from daily_reports where id=${id}
        and coalesce(disable,0)=0 and last_run_at=${stamp(now)} for update`.execute(trx)).rows[0]
      if (!active || !expected) return false
      const owner=await reportPrincipal(trx,active.owner_uid)
      if(!owner?.nativeActions?.reportToggle) return false
      return (await settings(trx,owner,id,'scheduled')).retryKey===expected
    })
  })
}

type Poll={time:number,clocks:Map<number,string>}
export async function tickNativeReports(db:Db,now:number,previous?:Poll):Promise<Poll|undefined> {
  if (!smtpRecipients().length) return
  const {rows}=await sql<Job>`select id,at_or_every,at_hour,at_min,at_hour_of_day_from,at_hour_of_day_to,
    at_day_of_week,at_day_of_month,every_min,timezone,last_run_at from daily_reports
    where coalesce(disable,0)=0 and report_type in (1,11,12,14,17,50,113,114,115,116) and owner_uid>0 and coalesce(owner_uid_custom_login,0)=0
    order by id`.execute(db)
  const clocks=new Map<number,string>()
  for(const row of rows) {
    const key=JSON.stringify({...row,last_run_at:null})
    clocks.set(row.id,key)
    try {
      const since=previous?.clocks.get(row.id)===key ? previous.time : undefined
      const slot=reportSlotSince(row,now,since)
      if (slot===undefined) continue
      const {status}=await scheduled(db,row.id,slot)
      if (status!=='accepted' && status!=='empty') console.warn('Scheduled report',row.id,status)
    } catch { console.warn('Scheduled report unavailable',row.id) }
  }
  return {time:now,clocks}
}
