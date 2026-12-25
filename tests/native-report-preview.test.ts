import test from 'node:test'
import assert from 'node:assert/strict'
import { previewDays, previewInterval, previewMetrics } from '../shared/nativeReportPreview.ts'
import { previewRows } from '../server/utils/native-report-preview.ts'
import { nativeReportTables } from '../server/utils/native-reports.ts'
import { previewColumns } from '../server/utils/native-report-scope.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import type { Identity } from '../shared/access.ts'

test('preview counts zero-second connections and applies the email limit after computing shares',()=>{
  const buckets=[
    {label:'101',calls:'3',answered:'3',seconds:'50'},
    {label:'102',calls:'2',answered:'1',seconds:'80'},
    {label:'104',calls:'1',answered:'0',seconds:null},
  ]
  const all=previewRows(buckets,[...previewMetrics],null)
  assert.deepEqual(all,[
    {label:'101',count:3,total_perc:50,duration_all:0.8,asr_all:100,acd_all:17},
    {label:'102',count:2,total_perc:33.3,duration_all:1.3,asr_all:50,acd_all:80},
    {label:'104',count:1,total_perc:16.7,duration_all:null,asr_all:0,acd_all:null},
  ])
  assert.deepEqual(previewRows(buckets,[...previewMetrics],1),all.slice(0,1))
  assert.equal(previewRows(buckets.slice(1),['total_perc'],1)[0]?.total_perc,66.7)
  assert.deepEqual(previewRows(buckets,[],1),[{label:'101',count:3}])
  assert.deepEqual(previewRows([],['asr_all'],null),[])
  assert.throws(()=>previewRows(Array(10001).fill(buckets[0]),[],1),{statusCode:422})
})

test('preview uses completed calendar days in the report zone and whole seconds for intervals',()=>{
  const now=Date.parse('2026-12-22T19:49:14.678Z')
  assert.deepEqual(previewDays(2,'Europe/Moscow',now),{
    from:'2026-12-20',through:'2026-12-21',zone:'Europe/Moscow',start:'2026-12-19 21:00:00',end:'2026-12-21 21:00:00',
  })
  const spring=previewDays(1,'Europe/Berlin',Date.parse('2026-03-30T12:00Z'))
  assert.equal(spring.start,'2026-03-28 23:00:00')
  assert.equal(spring.end,'2026-03-29 22:00:00')
  assert.deepEqual(previewInterval(30,'UTC',now),{
    from:'2026-12-22 19:19:14',through:'2026-12-22 19:49:13',zone:'UTC',start:'2026-12-22 19:19:14',end:'2026-12-22 19:49:14',
  })
  assert.throws(()=>previewDays(0,'UTC',now))
  assert.throws(()=>previewDays(2,'Bad/Zone',now))
  assert.throws(()=>previewInterval(1441,'UTC',now))
})

test('read-only report preview requires readable filters, report ACL and CDR columns',()=>{
  const cols=(source:string,keys:string[])=>keys.map(col=>({source,col}))
  const columns=[...cols('daily_reports',['id','descr','owner_uid','private','report_type','disable','timezone',
    'last_run_at','report_last_days',...previewColumns]),
    ...cols('daily_reports_users_groups',['daily_reports_id','type','user_id','group_id']),
    ...cols('users',['can_reports_edit']),...cols('groups',['can_reports_edit']),
    ...cols('cdr',['calldate','connect_duration','sipcallerip','sipcalledip','caller','called'])]
  const base=['sipcallerip','sipcalledip','caller','called','by_minutes','by_hours','by_days']
  assert.deepEqual(nativeReportTables(columns).preview,base)
  const extended=[...columns,...cols('cdr',['a_ua_id','caller_domain','lastSIPresponse_id']),
    ...cols('cdr_sip_response',['id','lastSIPresponse']),...cols('cdr_ua',['id','ua'])]
  assert.deepEqual(nativeReportTables(extended).preview,[...base,'lastSIPresponse','a_ua','caller_number_domain'])
  assert.deepEqual(nativeReportTables(extended.filter(c=>c.col!=='ua' && c.col!=='lastSIPresponse')).preview,
    [...base,'caller_number_domain'])
  for(const field of ['calldate','owner_uid','use_user_restriction','config_filter_cdr','group_id','can_reports_edit'])
    assert.equal(nativeReportTables(columns.filter(c=>c.col!==field)).preview,undefined)
  const actor:Identity={id:'gui:1',name:'test',provider:'voipmonitor',pending:false,grants:['calls'],
    nativeActions:{reportDefinitions:true,reportPreview:['caller']} as Identity['nativeActions']}
  const rights=(method:string,masked=false,user=actor)=>apiRights('/api/native-report-preview',method,{},false,masked,user)
  assert.deepEqual(rights('GET'),['calls'])
  assert.equal(rights('PUT'),null)
  assert.equal(rights('GET',true),null)
  assert.equal(rights('GET',false,{...actor,pending:true}),null)
  assert.equal(rights('GET',false,{...actor,nativeActions:undefined}),null)
})

test('time groups ignore body clipping and distinguish a zero-second answer from no connection',()=>{
  const rows=previewRows([
    {label:'2026-12-21 14:00',calls:1,answered:1,seconds:0},
    {label:'2026-12-21 14:30',calls:1,answered:0,seconds:null},
  ],[...previewMetrics],1,'by_minutes')
  assert.deepEqual(rows,[
    {label:'2026-12-21 14:00',count:1,total_perc:50,asr_all:100,acd_all:0,duration_all:null},
    {label:'2026-12-21 14:30',count:1,total_perc:50,asr_all:0,acd_all:null,duration_all:null},
  ])
})

test('missing user agents count toward percentages while absent SIP responses and domains retain their row',()=>{
  const buckets=[{label:null,calls:1,answered:0,seconds:null},{label:'PBX',calls:2,answered:1,seconds:15}]
  for (const group of ['a_ua','b_ua'] as const) {
    assert.deepEqual(previewRows(buckets,['total_perc'],null,group),[{label:'PBX',count:2,total_perc:66.7}])
  }
  assert.deepEqual(previewRows(buckets,[],1,'lastSIPresponse'),[{label:'',count:1}])
  const pair={label:'101',calls:1,answered:1,seconds:23}
  assert.deepEqual(previewRows([{...pair,domain:'lab.example'},{...pair,domain:null}],[],null,'caller_number_domain'),
    [{label:'101',count:1,domain:'lab.example'},{label:'101',count:1,domain:null}])
})
