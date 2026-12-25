import { rtpColumn } from './native-rtp-side.ts'
import { guiAlert, sipResponseTerms, type GuiAlert } from '../../shared/nativeAlerts.ts'
import { sql } from 'kysely'
import { jobFilter,type JobFilter } from './native-job-filter.ts'

export type AlertRecord=Record<string,unknown> & JobFilter & {
  id:number,descr:string|null,alert_type:number,owner_uid:number,disable:number,last_run_at:string|null,
  email:string|null,group_email:string|null,linked:number|string,sentCount:number|string,lastSent:number|null
}
const thresholds={1:'occurences_gt',2:'occurences_gt',5:'cps_gt',7:'asr_lt',15:'time_without_call_minutes',16:'acd_lt',54:'pdd_gt'} as const
const common=new Set(('id descr alert_type data_table disable owner_uid owner_uid_custom_login owner_name private use_user_restriction '+
  'every_min delay_execution_by_min maximum_oldest_cdr_hour select_sensors group_by group_by_secondary email cb_email_groups_id '+
  'disable_hyperlinks send_if note last_run_at group_email linked sentCount lastSent writable shared').split(' '))
const inactive=new Set(('agregation_sensors only_connected suppress_repeating_alerts custom_columns_enable cdr_report_in_attachment '+
  'cdr_recap_report_in_attachment summary_in_subject add_note2email').split(' '))

// A CDR that violates multiple quality limits counts as one incident.
function quality(row:AlertRecord) {
  const tests=[]
  const version=[]
  for(const [key,column,scale,op] of [
    ['mos_lt','mos_min_mult10',10,'<'],['packets_lost_perc_gt','packet_loss_perc_mult1000',1000,'>'],
    ['jitter_gt','jitter_mult10',10,'>'],['pdd_gt','progress_time',1,'>'],['pdd_lt','progress_time',1,'<'],
  ] as const) {
    const value=row[key]
    if(value==null || value==='') continue
    if(!['number','string'].includes(typeof value) || !/^\d{1,8}(\.\d{1,6})?$/.test(String(value))) return null
    const side=column==='progress_time'?0:row[key==='mos_lt'?'mos_side':key==='jitter_gt'?'jitter_side':'packets_lost_side']??0
    if(side!==0 && side!==1 && side!==2) return null
    tests.push(sql`${sql.ref('c.'+rtpColumn(column,side))} ${sql.raw(op)} ${Number(value)*scale}`)
    version.push([key,value,side])
  }
  for(const key of ['one_way','without_stream']) {
    if(![0,1].includes((row[key]??0) as number)) return null
    if(row[key]===1) {
      tests.push(key==='one_way'?sql`(c.connect_duration is not null and ((c.a_saddr is null) <> (c.b_saddr is null)))`:
        sql`(c.connect_duration is not null and c.a_saddr is null and c.b_saddr is null)`)
      version.push([key,1])
    }
  }
  return tests.length?{condition:sql.join(tests,sql` or `),version}:null
}

// Keep selectors outside the editable payload. A form save updates the
// threshold and delivery fields only, never a saved filter or grouping.
export function alertPlan(row:AlertRecord,groups:Parameters<typeof jobFilter>[1]) {
  const filter=jobFilter(row,groups,'alert')
  if(!filter || ![0,1].includes((row.only_connected??0) as number)) return null
  const grouping=row.group_by??'none'
  if(grouping!=='none' && (row.alert_type===15 ||
    (grouping!=='sip_src' && grouping!=='sip_dst' && grouping!=='number_src'))) return null
  const selectors=row.select_sensors
  if(typeof selectors!=='string' || (selectors!=='-1' && !/^[1-9]\d{0,4}(,[1-9]\d{0,4}){0,99}$/.test(selectors))) return null
  const sensors=selectors==='-1'?[]:selectors.split(',').map(Number)
  if(sensors.some(id=>id>65535)) return null
  const rule=readAlert({...row,ip:null,number:null,cb_ip_groups_id:null,cb_number_groups_id:null,
    config_filter_cdr:null,only_connected:0,group_by:'none',select_sensors:'-1'})
  if(!rule) return null
  const rtp=rule.kind===1?quality(row):null
  const group=grouping==='sip_src'?sql`inet_ntoa(c.sipcallerip)`:grouping==='sip_dst'?sql`inet_ntoa(c.sipcalledip)`:
    grouping==='number_src'?sql`c.caller`:null
  return {rule,group,rtp,filtered:!!(group || sensors.length || row.only_connected || filter.version.length),
    version:[grouping,sensors,row.only_connected,filter.version,rtp?.version],
    where:sql`${filter.where} ${sensors.length?sql`and c.id_sensor in (${sql.join(sensors)})`:sql``}
      ${row.only_connected===1?sql`and c.connect_duration is not null`:sql``}`}
}

// Reject any populated condition outside the form, including future columns.
// Don't silently evaluate a simpler rule than the one the owner saved.
export function readAlert(row:AlertRecord):GuiAlert|null {
  const kind=row.alert_type as GuiAlert['kind']
  if(!Object.hasOwn(thresholds,kind) || Number(row.linked)!==0 || !(row.owner_uid>0) || row.owner_uid_custom_login ||
    row.data_table!=='cdr' || row.select_sensors!=='-1' || row.send_if!==0 ||
    (row.group_by??'none')!=='none' || (row.group_by_secondary??'none')!=='none' ||
    ![0,1].includes(row.disable) || ![0,1].includes(Number(row.private)) ||
    ![0,1].includes(Number(row.use_user_restriction)) || (row.maximum_oldest_cdr_hour??12)!==12) return null
  const allowed=new Set<string>([thresholds[kind]])
  if(kind===1) {
    if(!quality(row) || (row.occurences_by??'total')!=='total') return null
    for(const key of ['mos_lt','packets_lost_perc_gt','jitter_gt','pdd_gt','pdd_lt','one_way','without_stream','occurences_by']) allowed.add(key)
    for(const key of ['mos_side','jitter_side','packets_lost_side']) if([0,1,2].includes(row[key] as number)) allowed.add(key)
  } else if(kind===2) {
    if((row.occurences_by??'total')!=='total' || typeof row.last_sip_response_num!=='string' ||
      !sipResponseTerms(row.last_sip_response_num)) return null
    allowed.add('last_sip_response_num')
    allowed.add('occurences_by')
  } else if(kind===5) {
    if((row.max_or_avg??'max')!=='max') return null
    allowed.add('max_or_avg')
  } else if(kind===15) {
    if(![0,1].includes(Number(row.time_without_call_only_connected??0))) return null
    allowed.add('time_without_call_only_connected')
  } else {
    allowed.add('time_basis')
    allowed.add('cdr_gt')
    if(kind===54 && row.avg_or_perc==='avg') allowed.add('avg_or_perc')
  }
  for(const [key,value] of Object.entries(row)) {
    if(value==null || value==='' || common.has(key) || allowed.has(key) || (value===0 && inactive.has(key))) continue
    if(key==='config_filter_cdr' && (value==='[]'||value==='{}')) continue
    return null
  }
  const parsed=guiAlert.safeParse({
    kind,name:row.descr,disabled:row.disable===1,private:row.private===1,every:row.every_min,delay:row.delay_execution_by_min??0,
    basis:row.time_basis??'calldate',code:kind===2?row.last_sip_response_num:'503',minCalls:row.cdr_gt??0,
    connected:row.time_without_call_only_connected===1,threshold:row[thresholds[kind]],
    addresses:(row.email||'').split(/[,;\n]/).map(s=>s.trim()).filter(Boolean),group:row.cb_email_groups_id??null,
  })
  return parsed.success ? parsed.data : null
}

// Any included value counts the call, any excluded value drops it. A call
// without a response passes a rule made of exclusions only.
export function responseMatch(code:string) {
  const terms=sipResponseTerms(code)
  if(!terms) throw new RangeError('Invalid SIP response rule')
  const test=(t:typeof terms[number])=>t.first===t.last ? sql`c.lastSIPresponseNum=${t.first}` :
    sql`c.lastSIPresponseNum between ${t.first} and ${t.last}`
  const yes=terms.filter(t=>!t.exclude).map(test),no=terms.filter(t=>t.exclude).map(test)
  const clauses=[]
  if(yes.length) clauses.push(sql`(${sql.join(yes,sql` or `)})`)
  if(no.length) clauses.push(sql`not coalesce((${sql.join(no,sql` or `)}),0)`)
  return sql`(${sql.join(clauses,sql` and `)})`
}

export function alertFields(r:GuiAlert) {
  return {
    descr:r.name,alert_type:r.kind,disable:Number(r.disabled),private:Number(r.private),
    every_min:r.every,delay_execution_by_min:r.delay,email:r.addresses.join(',')||null,cb_email_groups_id:r.group,
    [thresholds[r.kind]]:r.threshold,
    ...(r.kind===2 ? {last_sip_response_num:r.code,occurences_by:'total'} :
      r.kind===5 ? {max_or_avg:'max'} : r.kind===15 ? {time_without_call_only_connected:Number(r.connected)} :
      {time_basis:r.basis,cdr_gt:r.minCalls}),
  }
}
