import { rtpColumn,rtpSideColumns } from '../server/utils/native-rtp-side.ts'
import { sendEnvelopes } from '../server/utils/native-report-run.ts'
import { DummyDriver,Kysely,MysqlAdapter,MysqlIntrospector,MysqlQueryCompiler,sql } from 'kysely'
import { reportGraphics } from '../server/utils/summary-document.ts'
import { detailPages } from '../server/utils/native-report-details.ts'
import { jobFilter } from '../server/utils/native-job-filter.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { reportDue,reportSlotSince,runRequest } from '../shared/nativeReportRun.ts'
import { previewDays,availableMetrics } from '../shared/nativeReportPreview.ts'
import { nativeMail,recipients,deliveryPlan } from '../server/utils/native-report-mail.ts'
import { incidents,trafficPeaks } from '../server/utils/native-report-details.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { nativeReportTables, reportColumns } from '../server/utils/native-reports.ts'
import type { Identity } from '../shared/access.ts'

const clock={at_or_every:'at' as const,at_day_of_week:'1',at_day_of_month:25,at_hour:2,at_min:30,
  at_hour_of_day_from:null,at_hour_of_day_to:null,every_min:null,timezone:'Europe/Berlin',last_run_at:null}
test('report scheduling checks local calendar, exact minute and DST fallback',()=>{
  const now=Date.parse('2026-10-25T00:30:45Z')
  assert.equal(reportDue(clock,now),true)
  assert.equal(reportDue({...clock,at_day_of_week:'2'},now),false)
  assert.equal(reportDue({...clock,at_day_of_month:24},now),false)
  assert.equal(reportDue(clock,now+60000),false)
  assert.equal(reportDue({...clock,last_run_at:'2026-10-25 00:30:00'},now+3600000),false)
})
test('intervals honor overnight hours and the previous claim',()=>{
  const row={...clock,timezone:'UTC',at_or_every:'every' as const,at_day_of_week:null,at_day_of_month:null,
    at_hour_of_day_from:23,at_hour_of_day_to:2,every_min:60,last_run_at:'2026-01-31 23:30:00'}
  assert.equal(reportDue(row,Date.parse('2026-02-01T00:29Z')),false)
  assert.equal(reportDue(row,Date.parse('2026-02-01T00:30Z')),true)
  assert.equal(reportDue(row,Date.parse('2026-02-01T03:30Z')),false)
  assert.equal(reportDue({...row,last_run_at:'invalid'},Date.parse('2026-02-01T01:00Z')),false)
})
test('whole months use completed calendar days, including leap day',()=>{
  const now=Date.parse('2024-03-05T05:30Z')
  assert.deepEqual(previewDays(0,'Europe/Moscow',now,'previous'),{from:'2024-02-01',through:'2024-02-29',
    start:'2024-01-31 21:00:00',end:'2024-02-29 21:00:00',zone:'Europe/Moscow'})
  assert.equal(previewDays(0,'UTC',now,'current').through,'2024-03-04')
  assert.deepEqual(availableMetrics(['mos_all','packets_lost_all','pdd_all'],true).slice(4),['pdd_all'])
})
test('recipients come only from the saved report and the complete server allowlist',()=>{
  const allowed=['a@example.invalid','b@example.invalid']
  assert.deepEqual(recipients(allowed[0]!,allowed.join(';'),allowed),allowed)
  assert.deepEqual(recipients(allowed[0]!,'third@example.invalid',allowed),[])
  const many=Array.from({length:25},(_,i)=>'recipient'+i+'@example.invalid')
  assert.deepEqual(deliveryPlan(many.join(';'),'skip@example.invalid',many),{addresses:many,partial:true})
  assert.deepEqual(deliveryPlan('skip@example.invalid',null,many),{addresses:[],partial:false})
  assert.deepEqual(recipients(many.join(';'),null,many),many)
  const req={id:1,action:'send',revision:'a'.repeat(64)}
  assert.ok(runRequest.safeParse(req).success)
  assert.ok(!runRequest.safeParse({...req,recipients:allowed}).success)
})
test('body limit never clips the spreadsheet and untrusted values are escaped',async()=>{
  const report={from:'2026-01-01',through:'2026-01-01',zone:'UTC',group:'caller' as const,
    note:'<script>test</script>',metrics:[],rows:[{label:'=1+1',count:2},{label:'omitted',count:1}]}
  for (const format of ['csv_plain','csv_zip','ods'] as const) {
    const mail=await nativeMail(report,'test\r\nheader',1,format)
    assert.doesNotMatch(mail.subject,/[\r\n]/)
    assert.doesNotMatch(mail.html,/<script>|omitted/)
    assert.match(mail.html,/&lt;script&gt;/)
    const file=mail.attachments[0]!.content
    assert.match(file.toString(),/omitted/)
    if (format==='csv_plain') assert.match(file.toString(),/"'=1\+1"/)
    else assert.equal(file.subarray(0,2).toString(),'PK')
    if (format==='ods') assert.match(file.toString(),/META-INF\/manifest.xml/)
  }
})
test('RTP thresholds combine flags once per call and retain all linked IDs',()=>{
  const c={id:'12345678901234567',start:'2026-01-01 10:00:00',seconds:90,connected:0,caller:'101',called:'202',
    src:'192.0.2.1',dst:'192.0.2.2',payload:8,a:'192.0.2.1',b:'192.0.2.2',mos:3.7,loss:3.5,jitter:4.5,rtcp:null}
  const result=incidents([c,{...c,id:'2',mos:4,a:null,b:null,loss:2,jitter:2}],
    {report_type:1,mos_lt:4,packets_lost_perc_gt:2,jitter_gt:2,without_stream:1},1)
  const sided=incidents([c],{report_type:1,mos_lt:4,mos_side:1,jitter_gt:2,jitter_side:2},1)
  assert.deepEqual(sided.tables[0]?.lines.slice(0,2).map(x=>x[0]),['MOS A','Jitter B'])
  assert.equal(rtpColumn('jitter_mult10',2),'b_avgjitter_mult10')
  assert.throws(()=>rtpColumn('jitter_mult10',3))
  assert.deepEqual(result.links,[c.id,'2'])
  assert.deepEqual(result.tables[0]?.lines.at(-1),['Incidents','','','2','100.0'])
  assert.equal(result.tables[1]?.lines.length,1)
  assert.equal(result.tables[1]?.lines[0]?.[0],'MPJ')
})
test('traffic counts starts per second and peaks of overlapping calls, excluding end instants',()=>{
  const calls=[{at:0.1,seconds:119.9},{at:0.9,seconds:10},{at:120,seconds:60},{at:180,seconds:2}]
  assert.deepEqual(trafficPeaks(calls,60,5,true),[2,0,1,1,0])
  assert.deepEqual(trafficPeaks(calls,60,5,false),[2,1,1,1,0])
  assert.deepEqual(trafficPeaks([{at:0,seconds:60}],60,2,false),[1,0])
})
test('an RTP report without thresholds includes all visible records',()=>{
  const call={id:'1',start:'2026-01-01 10:00:00',seconds:0,connected:null,caller:'101',called:'202',
    src:'192.0.2.1',dst:'192.0.2.2',payload:null,a:null,b:null,mos:null,loss:null,jitter:null,rtcp:null}
  assert.deepEqual(incidents([call],{report_type:1},null).links,['1'])
  assert.deepEqual(incidents([call],{report_type:1,without_stream:1},null).links,[])
  const connected={...call,connected:0}
  const result=incidents([{...connected,a:call.src},{...connected,id:'2',b:call.dst},{...connected,id:'3'}],
    {report_type:1,one_way:1},null)
  assert.deepEqual(result.links,['1','2'])
  assert.deepEqual(result.tables[1]?.lines.map(line=>line[0]),['O','O'])
})

test('native execution and archive use separate rights, masking and verbs',()=>{
  const actor:Identity={id:'gui:7',name:'test',provider:'voipmonitor',pending:false,grants:['calls'],
    nativeActions:{reportDefinitions:true,reportSend:true,sentReports:true,reportArchive:true} as Identity['nativeActions']}
  const rights=(path:string,method:string,override:Partial<Identity>={},mask=false)=>
    apiRights('/api/native-report-'+path,method,{},false,mask,{...actor,...override})
  assert.deepEqual(rights('run','POST'),['calls'])
  assert.equal(rights('run','DELETE'),null)
  assert.deepEqual(rights('archive','GET'),[])
  assert.equal(rights('archive','POST'),null)
  assert.equal(rights('archive','GET',{restricted:true}),null)
  for(const path of ['run','archive']) {
    assert.equal(rights(path,'GET',{},true),null)
    assert.equal(rights(path,'GET',{pending:true}),null)
    assert.equal(rights(path,'GET',{nativeActions:undefined}),null)
    assert.equal(rights(path,'GET',{provider:undefined}),null)
  }
})

test('scheduler needs separate grants to record the claim, archive and linked calls',()=>{
  const columns=(source:string,cols:string[])=>cols.map(col=>({source,col,can_update:1,can_insert:1}))
  const profile=['can_reports_edit','can_reports_show_sent']
  const schema=[...columns('daily_reports',reportColumns),...columns('users',profile),...columns('groups',profile),
    ...columns('daily_reports_users_groups',['daily_reports_id','type','user_id','group_id']),
    ...columns('cdr',['calldate','connect_duration','duration']),
    ...columns('daily_reports_cdr',['daily_reports_sended_id','cdr_id']),
    ...columns('daily_reports_sended',['id','daily_reports_id','day','send_time','subject','send_email','content'])]
  assert.equal(nativeReportTables(schema).toggle,true)
  const sides=columns('cdr',rtpSideColumns)
  assert.equal(nativeReportTables([...schema,...sides]).execution?.rtpSides,true)
  for(const missing of sides)
    assert.equal(nativeReportTables([...schema,...sides.filter(s=>s!==missing)]).execution?.rtpSides,false)
  assert.equal(nativeReportTables(schema).execution?.links,true)
  for (const field of ['last_run_at','disable','content','send_time']) {
    const policy=nativeReportTables(schema.map(c=>c.col===field ? {...c,can_update:0,can_insert:0} : c))
    assert.equal(policy.toggle,undefined)
    assert.equal(policy.archive,true)
    assert.equal(policy.send,true)
  }
  assert.equal(nativeReportTables(schema.filter(c=>c.col!=='cdr_id')).execution?.links,false)
  assert.equal(nativeReportTables(schema.filter(c=>c.col!=='content')).archive,undefined)
})

test('native chart mail includes an oriented PDF only when requested',async()=>{
  const png=reportGraphics().createCanvas(60,40).toBuffer('image/png').toString('base64')
  const report={from:'2026-01-01',through:'2026-01-01',zone:'UTC',group:'caller' as const,
    note:null,metrics:[],rows:[],images:[{name:'День',png},{name:'Night',png}]}
  assert.equal((await nativeMail(report,'test',null,null)).attachments.length,2)
  for(const landscape of [false,true]) {
    const mail=await nativeMail(report,'test',null,null,{landscape})
    const file=mail.attachments.find(a=>a.contentType==='application/pdf')!.content.toString('latin1')
    assert.match(file,/^%PDF/)
    assert.equal(file.match(/\/Type\s*\/Page\b/g)?.length,2)
    assert.match(file,landscape?/842 595/:/595 842/)
  }
})

test('report groups intersect saved conditions, page beyond 10000 and keep exact bigint cursors',async()=>{
  const db=new Kysely<any>({dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
    createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()}})
  try {
    const groups={ip:new Map([[2,'192.0.2.0/24']]),number:new Map([[3,'123']])}
    const row={cb_ip_groups_id:2,cb_number_groups_id:3,config_filter_cdr:'{"fsipresponse":503}'}
    const filter=jobFilter(row,groups,'report')!
    assert.match(filter.where.compile(db).sql,/sipcalledip between .* and .*caller like .* and .*lastSIPresponseNum/)
    assert.equal(jobFilter({...row,config_filter_cdr:'{"unknown":1}'},groups,'report'),null)
    assert.equal(jobFilter({...row,cb_number_groups_id:4},groups,'report'),null)
    const start='2026-01-01 00:00:00.123'
    const calls=Array.from({length:10001},(_,i)=>({id:String(9007199254740993n+BigInt(i)),start}))
    let offset=0
    const executor=db.getExecutor()
    Object.assign(executor,{executeQuery:async (query:{parameters:unknown[]})=>{
      if(offset) assert.deepEqual(query.parameters.slice(-3),[start,start,calls[offset-1]!.id])
      const rows=calls.slice(offset,offset+1000)
      offset+=rows.length
      return {rows}
    }})
    assert.deepEqual(await detailPages(db,sql`select c.ID from cdr c where ${filter.where}`),calls)
  } finally {await db.destroy()}
})

test('a late poll catches a missed local minute once and uses the scheduled day',()=>{
  const at=Date.parse('2026-10-25T00:30:00Z')
  assert.equal(reportSlotSince(clock,at+200000,at-1000),at)
  assert.equal(reportSlotSince(clock,at+200000),undefined)
  assert.equal(reportSlotSince(clock,at+200000,at+1000),undefined)
  assert.equal(reportSlotSince({...clock,last_run_at:'2026-10-25 00:30:00'},at+3900000,at),undefined)
  const daily={...clock,timezone:'UTC',at_hour:23,at_min:59}
  const midnight=Date.parse('2026-10-26T00:00:00Z')
  assert.equal(reportSlotSince(daily,midnight+60000,midnight-90000),midnight-60000)
  assert.equal(reportSlotSince(daily,midnight+86400000,midnight-90000),undefined)
  assert.equal(reportSlotSince({...clock,at_day_of_week:null,at_day_of_month:null},
    Date.parse('2026-03-29T01:10Z'),Date.parse('2026-03-29T00:59Z')),undefined)
})

test('only definite temporary report failures retry, once per address, with fresh approval',async()=>{
  const calls:string[]=[]
  const result=await sendEnvelopes(['accepted','temporary','unknown','rejected'],async address=>{
    calls.push(address)
    return {status:calls.length===5?'accepted':address as 'accepted'|'temporary'|'unknown'|'rejected'}
  },async()=>true)
  assert.deepEqual(calls,['accepted','temporary','unknown','rejected','temporary'])
  assert.deepEqual(result,{sent:['accepted','temporary'],uncertain:true})
  for(const approved of [true,false,undefined]) {
    let count=0
    await sendEnvelopes(['test'],async()=>{count++;return {status:'temporary'}},
      approved===undefined?undefined:async()=>approved)
    assert.equal(count,approved?2:1)
  }
})
