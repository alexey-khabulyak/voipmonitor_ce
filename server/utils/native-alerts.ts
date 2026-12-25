import { sensorBoundary } from './sensor-clock.ts'
import { createHash } from 'node:crypto'
import { createError } from 'h3'
import { sql,type Kysely } from 'kysely'
import type { Schema } from './db.ts'
import type { Identity } from '../../shared/access.ts'
import { alertCondition, triggered, type AlertCommand, type AlertResponse, type GuiAlert, type GuiAlertState } from '../../shared/nativeAlerts.ts'
import { reportAccess } from './native-report-scope.ts'
import { recipients,deliveryPlan } from './native-report-mail.ts'
import { smtpRecipients,sendSmtpMail } from './mail.ts'
import { canRunNativeAlert } from './native-auth.ts'
import { alertPlan,alertFields,responseMatch,type AlertRecord } from './native-alert-rule.ts'
import { jobGroups } from './native-job-filter.ts'

type Plan=ReturnType<typeof alertPlan>

type Db=Kysely<Schema>
const denied=()=>createError({statusCode:403,statusMessage:'Alert unavailable'})
const conflict=()=>createError({statusCode:409,statusMessage:'Reload alerts'})
const stamp=(ms:number)=>new Date(ms).toISOString().slice(0,19).replace('T',' ')
const uid=(actor:Identity)=>Number(actor.id.slice(4))
// MySQL can return different JS types for aggregate and EXISTS expressions
// on a list and on a single locked row. Compare normalized form values.
function version(row:AlertRecord,plan:Plan) {
  const values=[row.id,row.owner_uid,plan?.rule,plan?.version,row.last_run_at,row.group_email,Number(row.shared),Number(row.sentCount),Number(row.lastSent)]
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}
const dependencies=['alerts_mute','alerts_groups_mute','alerts_groups','alerts_groups_last','alerts_telegram_chats','alerts_fraud','alerts_trends','alerts_reg_filters']
const linked=sql.join(dependencies.map(table=>sql`exists(select 1 from ${sql.table(table)} d where d.alerts_id=r.id)`),sql` or `)

async function records(db:Db,actor?:Identity,id?:number) {
  const write=actor ? reportAccess(true,actor,'alerts') : sql`0`
  return (await sql<AlertRecord>`select r.*,e.email group_email,(${linked}) linked,${write} writable,
    exists(select 1 from alerts_users_groups g where g.alerts_id=r.id) shared,
    (select count(*) from alerts_sended s where s.alerts_id=r.id) sentCount,
    (select max(s.id) from alerts_sended s where s.alerts_id=r.id) lastSent
    from alerts r left join cb_email_groups e on e.id=r.cb_email_groups_id
    ${actor ? sql`join users u on u.id=${uid(actor)} where ${reportAccess(false,actor,'alerts')}` : sql`where 1`}
    ${id ? sql`and r.id=${id}` : sql``} order by r.id desc limit 500`.execute(db)).rows
}

function describe(row:AlertRecord,actor:Identity,allowed:string[],plan:Plan):GuiAlertState['rules'][number] {
  const rule=plan?.rule??null
  const delivery=deliveryPlan(row.email,row.group_email,allowed)
  const owner=row.owner_uid===uid(actor) || (actor.grants.includes('users') && actor.grants.includes('groups'))
  const editable=!!(rule && Number(row.writable)===1 && owner && actor.nativeActions?.alertEdit)
  return {id:row.id,name:row.descr||'#'+row.id,kind:row.alert_type,disabled:!!row.disable,last:row.last_run_at,
    rule:editable ? rule : null,editable,version:version(row,plan),filtered:!!plan?.filtered,
    issue:!rule?'unsupported':!allowed.length?'smtp':(rule.group && !row.group_email) ||
      !delivery.addresses.length?'recipients':delivery.partial?'partial':null,
    canDelete:editable && rule?.kind!==1 && !!row.disable && Number(row.shared)===0 && !Number(row.sentCount),
    canPurge:editable && rule?.kind!==1 && !!row.disable && !!Number(row.sentCount) && !!actor.nativeActions?.alertSent,
    ready:!!(editable && rule && (!rule.group || row.group_email) && recipients(row.email,row.group_email,allowed).length)}
}

export async function nativeAlertPage(db:Db,actor:Identity):Promise<GuiAlertState> {
  const rights=actor.nativeActions
  const allowed=rights?.alertEdit ? smtpRecipients() : []
  const rows=rights?.alertEdit ? await records(db,actor) : []
  const lookup=await jobGroups(db,rows)
  const rules=rows.map(row=>describe(row,actor,allowed,alertPlan(row,lookup)))
  const groups=rights?.alertEdit ? (await sql<{id:number,name:string,email:string}>`
    select id,descr name,email from cb_email_groups order by descr`.execute(db)).rows
    .filter(g=>recipients(null,g.email,allowed).length).map(({id,name})=>({id,name})) : []
  const history=rights?.alertSent ? (await sql<GuiAlertState['history'][number]>`
    select s.id,r.id ruleId,coalesce(r.descr,'') name,s.send_time time,left(s.subject,512) subject,
      left(s.send_email,1024) as ${sql.ref('to')},left(coalesce(s.content,''),8192) body
    from alerts_sended s join alerts r on r.id=s.alerts_id join users u on u.id=${uid(actor)}
    where ${reportAccess(false,actor,'alerts')} order by s.send_time desc,s.id desc limit 200`.execute(db)).rows : []
  return {rules,groups,allowed,history}
}

async function measure(db:Db,plan:NonNullable<Plan>,now:number) {
  const {rule:r,group}=plan
  const end=Math.floor(now/60000)*60000-r.delay*60000
  const from=stamp(end-(r.kind===15 ? r.threshold : r.every)*60000),to=stamp(end)
  const date=sql.ref([7,16,54].includes(r.kind) ? r.basis : 'calldate')
  const where=sql`${date}>=${sensorBoundary(from)} and ${date}<${sensorBoundary(to)} and ${plan.where}
    ${r.kind===15 && r.connected ? sql`and connect_duration is not null` : sql``}`
  const metric=plan.rtp ? sql`count(case when ${plan.rtp.condition} then 1 end)` : r.kind===2 ? sql`count(case when ${responseMatch(r.code)} then 1 end)` :
    r.kind===7 ? sql`100*count(connect_duration)/nullif(count(*),0)` :
    r.kind===16 ? sql`avg(connect_duration)` : r.kind===54 ? sql`avg(progress_time)` : sql`count(*)`
  const field=group?sql`${group} label,`:sql``
  const by=group?sql`group by label order by label limit 501`:sql``
  const query=r.kind===5 ? sql`select /*+ MAX_EXECUTION_TIME(5000) */ ${group?sql`label,`:sql``} sum(n) total,coalesce(max(n),0) result
    from (select ${field} count(*) n from cdr c where ${where} group by ${group?sql`label,`:sql``} floor(unix_timestamp(calldate))) counts ${by}` :
    sql`select /*+ MAX_EXECUTION_TIME(5000) */ ${field} count(*) total,${metric} result from cdr c where ${where} ${by}`
  const rows=(await query.execute(db)).rows as {label?:string,total:string,result:string|null}[]
  if(rows.length>500) throw createError({statusCode:413})
  if(!group && !rows.length) throw createError({statusCode:503,statusMessage:'Measurement unavailable'})
  const metricName={1:'RTP',2:'SIP',5:'CPS',7:'ASR (%)',15:'No calls',16:'ACD (s)',54:'PDD (s)'}[r.kind]
  let hit=false
  const lines=rows.map(data=>{
    const value=data.result==null?null:Number(data.result),count=Number(data.total)
    const alarm=triggered(r,count,value)
    hit ||= alarm
    return [group?String(data.label??'—').replace(/[\r\n]/g,' '):'','CDR: '+count,
      'Value: '+(value===null?'—':Number(value.toFixed(3))),alarm?'TRIGGERED':'OK'].filter(Boolean).join(' · ')
  })
  const text=[r.name,from+' – '+to+' UTC',metricName+' '+alertCondition(r),...lines].join('\n')
  return {text,hit}
}

async function deliver(db:Db,packet:{id:number,addresses:string[],name:string,text:string}):Promise<AlertResponse> {
  const {id,addresses,name,text}=packet
  const accepted:string[]=[]
  let uncertain=false
  const subject='VoIPmonitor: '+name
  for(const address of addresses) {
    const result=await sendSmtpMail(address,{subject,text})
    if(result.status==='accepted') accepted.push(address)
    if(result.status==='unknown') uncertain=true
  }
  if(accepted.length) {
    try {
      await sql`insert into alerts_sended(alerts_id,subject,content,send_time,send_email)
        values(${id},${subject},${text},utc_timestamp(),${accepted.join(',')})`.execute(db)
    } catch { return {id,status:'unarchived'} }
  }
  return {id,status:uncertain?'unknown':accepted.length===addresses.length?'accepted':accepted.length?'partial':'failed'}
}

// Lock the rule before the first consistent read. Commit the scheduled slot
// before contacting SMTP so two workers cannot send it concurrently.
async function execute(db:Db,now:number,id:number,manual?:{actor:Identity,cmd:Extract<AlertCommand,{version:string}>}) {
  const packet=await db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
    const actor=manual?.actor,cmd=manual?.cmd
    const [lock]=(await sql<{id:number}>`select id from alerts where id=${id} for update`.execute(trx)).rows
    if(!lock) throw conflict()
    const [row]=await records(trx,actor,id)
    if(!row || row.id!==id) throw denied()
    const allowed=smtpRecipients()
    const plan=alertPlan(row,await jobGroups(trx,[row]))
    const rule=plan?.rule
    if(!manual && (!rule || rule.disabled || (row.last_run_at && row.last_run_at>stamp(now-rule.every*60000)))) return
    if(!rule || !plan) throw denied()
    if(actor && cmd) {
      const current=describe(row,actor,allowed,plan)
      if(!current.editable || (rule.kind===1 && cmd.action!=='preview' && cmd.action!=='send')) throw denied()
      if(cmd.version!==current.version) throw conflict()
      if(cmd.action==='delete') {
        if(!current.canDelete) throw conflict()
        await sql`delete from alerts where id=${id}`.execute(trx)
        return
      }
      if(cmd.action==='purge') {
        if(!current.canPurge) throw denied()
        for(const table of ['alerts_cdr','alerts_message'])
          await sql`delete x from ${sql.table(table)} x join alerts_sended s on s.id=x.alerts_sended_id where s.alerts_id=${id}`.execute(trx)
        await sql`delete from alerts_sended where alerts_id=${id}`.execute(trx)
        return
      }
      if(cmd.action==='edit') {
        if(cmd.rule.kind!==rule.kind || (Number(row.shared)!==0 && rule.private!==cmd.rule.private)) throw conflict()
        await saveRule(trx,actor,cmd.rule,id)
        return
      }
    }
    const addresses=manual ? recipients(row.email,row.group_email,allowed) : deliveryPlan(row.email,row.group_email,allowed).addresses
    if(cmd?.action!=='preview' && (!addresses.length || (rule.group && !row.group_email))) {
      if(manual) throw conflict()
      return
    }
    if(!await canRunNativeAlert(trx,row.owner_uid)) {
      if(manual) throw denied()
      return
    }
    const {hit,text}=await measure(trx,plan,now)
    if(!manual) {
      await sql`update alerts set last_run_at=${stamp(now)} where id=${id}`.execute(trx)
      if(!hit) return
    }
    return {id,name:rule.name,addresses,text}
  })
  if(!packet) return {id}
  if(manual?.cmd.action==='preview') return {id,text:packet.text}
  return deliver(db,packet)
}

async function saveRule(db:Db,actor:Identity,rule:GuiAlert,id?:number) {
  if(actor.nativeActions?.privateAlerts && !rule.private) throw denied()
  const group=rule.group ? (await sql<{email:string}>`select email from cb_email_groups where id=${rule.group} lock in share mode`.execute(db)).rows[0]?.email : null
  if((rule.group && !group) || ((!rule.disabled || rule.group || rule.addresses.length) &&
    !recipients(rule.addresses.join(','),group||null,smtpRecipients()).length)) throw conflict()
  const fields={...alertFields(rule),...(!id ? {owner_uid:uid(actor),data_table:'cdr',select_sensors:'-1',maximum_oldest_cdr_hour:12,
    use_user_restriction:1,group_by:'none',group_by_secondary:'none',disable_hyperlinks:1,send_if:0} : {})}
  const assignments=sql.join(Object.entries(fields).map(([key,v])=>sql`${sql.ref(key)}=${v}`))
  if(id) {
    await sql`update alerts set ${assignments} where id=${id}`.execute(db)
    return id
  }
  return Number((await sql`insert into alerts set ${assignments}`.execute(db)).insertId)
}

export async function changeNativeAlert(db:Db,actor:Identity,cmd:AlertCommand):Promise<AlertResponse> {
  if(!actor.nativeActions?.alertEdit || actor.provider!=='voipmonitor' || actor.restricted || actor.numberMask) throw denied()
  if(cmd.action==='create') return {id:await db.transaction().execute(trx=>saveRule(trx,actor,cmd.rule))}
  return execute(db,Date.now(),cmd.id,{actor,cmd})
}

export async function tickNativeAlerts(db:Db,now:number) {
  if(!smtpRecipients().length) return
  const due=(await sql<{id:number}>`select id from alerts where disable=0 and alert_type in (1,2,5,7,15,16,54)
    and every_min between 1 and 1440 and (last_run_at is null or timestampadd(minute,every_min,last_run_at)<=${stamp(now)})
    order by last_run_at,id`.execute(db)).rows
  for(const {id} of due) {
    try {
      const result:AlertResponse=await execute(db,now,id)
      if(result.status && result.status!=='accepted') console.error('Alert delivery',id,result.status)
    } catch(error) { console.error('Alert check failed',id,(error as {code?:string}).code) }
  }
}
