import test from 'node:test'
import assert from 'node:assert/strict'
import { scheduleChange, scheduleColumns, schedulePatch, type ReportSchedule } from '../shared/nativeReportSchedule.ts'
import { scheduleEdits } from '../server/utils/native-report-schedule.ts'
import { nativeReportTables } from '../server/utils/native-reports.ts'

const revision='a'.repeat(64)
const report:ReportSchedule={
  revision,type:1,groups:[{id:2,name:'Team'}],fields:scheduleColumns,
  values:{at_or_every:'at',at_hour:0,at_min:1,at_day_of_week:null,at_day_of_month:null,
    at_hour_of_day_from:null,at_hour_of_day_to:null,every_min:null,every_interval_offset_min:null,
    report_last_days:1,report_whole_month:null,timezone:null,email:'test@example.invalid',cb_email_groups_id:null},
}
const parse=(patch:unknown)=>scheduleChange.parse({revision,patch})

test('native schedule accepts only bounded stock fields, valid zones and plain recipient addresses',()=>{
  for (const patch of [{},{at_hour:24},{at_min:-1},{at_min:60},{every_min:0},{every_min:1441},
    {every_interval_offset_min:121},{at_hour_of_day_to:24},{at_day_of_week:'1,1'},{at_day_of_week:'0'},
    {at_day_of_month:32},{report_last_days:366},{report_last_days:0},{report_whole_month:'week'},
    {timezone:'Unknown/Zone'},{cb_email_groups_id:0},{email:'a@example.org\r\nBcc: other@example.org'},
    {email:'invalid'},{email:', ;'},{owner_uid:8},{private:1},{disable:0},{send_if:0},{last_run_at:null}])
    assert.ok(!scheduleChange.safeParse({revision,patch}).success,JSON.stringify(patch))
  for (const separator of ['\n',',',';']) {
    const email='one@example.invalid'+separator+'two@example.invalid'
    assert.equal(parse({email}).patch.email,email)
  }
  assert.equal(parse({timezone:'Europe/Moscow',report_last_days:365}).patch.report_last_days,365)
})

test('report edits preserve hidden parameters and enforce calendar, period and report type combinations',()=>{
  const {values}=report
  const interval={...values,at_or_every:'every' as const,every_min:60,at_hour:3,report_last_days:7}
  assert.deepEqual(schedulePatch(1,values,interval),{at_or_every:'every',every_min:60})
  const monthly={...values,report_last_days:4,report_whole_month:'current' as const}
  assert.deepEqual(schedulePatch(1,values,monthly),{report_whole_month:'current'})
  for(const patch of [{every_min:12},{at_or_every:'every'},{report_whole_month:'current',report_last_days:4},
    {at_day_of_month:4,at_day_of_week:'1,3'},{email:null}])
    assert.throws(()=>scheduleEdits(report,parse(patch)),{statusCode:400})
  const repeat=parse({at_or_every:'every',every_min:1440,every_interval_offset_min:0})
  for(const type of [1,11,14,113,115]) assert.equal(scheduleEdits({...report,type},repeat).length,3)
  for(const type of [12,17,50,114,116]) assert.throws(()=>scheduleEdits({...report,type},repeat),{statusCode:400})
  for(const type of [1,12,14,114]) assert.equal(scheduleEdits({...report,type},parse({report_last_days:31})).length,1)
  assert.throws(()=>scheduleEdits({...report,type:11},parse({report_last_days:31})),{statusCode:400})
})

test('schedule revisions, column grants and the stock group directory constrain updates',()=>{
  assert.throws(()=>scheduleEdits(report,{revision:'b'.repeat(64),patch:{at_min:8}}),{statusCode:409})
  assert.throws(()=>scheduleEdits({...report,fields:['email']},parse({at_min:8})),{statusCode:403})
  assert.throws(()=>scheduleEdits(report,parse({cb_email_groups_id:3})),{statusCode:403})
  assert.deepEqual(scheduleEdits(report,parse({email:null,cb_email_groups_id:2})),
    [{key:'email',value:null},{key:'cb_email_groups_id',value:2}])
  const columns=Object.entries({
    daily_reports:['id','descr','private','owner_uid','owner_uid_custom_login','disable','report_type','last_run_at',...scheduleColumns],
    daily_reports_users_groups:['daily_reports_id','type','user_id','group_id'],
    users:['can_reports_edit'],groups:['can_reports_edit'],cb_email_groups:['id','descr'],
  }).flatMap(([source,keys])=>keys.map(col=>({source,col,can_update:['email','cb_email_groups_id'].includes(col)?1:0})))
  assert.deepEqual(nativeReportTables(columns).schedule,{fields:['email','cb_email_groups_id'],groups:true})
  assert.deepEqual(nativeReportTables(columns.filter(c=>c.source!=='cb_email_groups')).schedule,{fields:['email'],groups:false})
  assert.equal(nativeReportTables(columns.map(c=>({...c,can_update:0}))).schedule,undefined)
  const old=nativeReportTables(columns.filter(c=>c.col!=='at_day_of_week'))
  assert.equal(old.schedule,undefined)
  assert.ok(old.definitions)
})
