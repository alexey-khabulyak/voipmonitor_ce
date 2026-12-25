import test from 'node:test'
import assert from 'node:assert/strict'
import { parameterChange,parameterPatch,proxyColumns,rtpColumns,trafficColumns,type ReportParameters } from '../shared/nativeReportParameters.ts'
import { nativeReportParameters,parameterEdits,parameterPolicy } from '../server/utils/native-report-parameters.ts'
import { nativeReportTables } from '../server/utils/native-reports.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import type { Identity } from '../shared/access.ts'

const revision='1'.repeat(64)
const rtp:ReportParameters={revision,type:1,values:{mos_side:0,mos_lt:3.5,delay_limit_ge:null,delay_count_gt:null},
  fields:rtpColumns,ipGroups:[{id:2,name:'A'}],numberGroups:[{id:3,name:'B'}]}
const body=(patch:unknown,type=1)=>parameterChange.parse({revision,type,patch})

const proxy:ReportParameters={revision,type:12,fields:proxyColumns,
  values:{pmd_mos_border_1:3.7,pmd_mos_border_2:4.2,pmd_detail:0,pmd_proxy_ip:'192.0.2.1',
    cb_pmd_proxy_ip_groups_id:null,pmd_cdr_custom_headers_id:15},
  ipGroups:[{id:2,name:'Edge'}],proxyHeaders:[{id:15,name:'Department'},{id:18,name:'Fixed'}]}

test('proxy report requires a proxy IP or group, both MOS borders and a numeric header reference',()=>{
  const edit=(patch:unknown)=>parameterEdits(proxy,body(patch,12))
  for (const patch of [{pmd_proxy_ip:'192.0.2.300'},{pmd_proxy_ip:'192.0.2.1\n'.repeat(30)},
    {pmd_mos_border_1:null},{pmd_mos_border_2:5.1},{pmd_detail:true},{pmd_cdr_custom_headers_id:0},
    {pmd_cdr_custom_headers_id:'custom_header_1_1'},{pmd_cdr_custom_headers_id:null},{mos_lt:2},
    {cdr_sum_type:'caller'},{private:1}]) assert.throws(()=>body(patch,12))
  assert.throws(()=>edit({pmd_proxy_ip:null}),{statusCode:400})
  assert.throws(()=>edit({pmd_cdr_custom_headers_id:19}),{statusCode:403})
  assert.throws(()=>edit({cb_pmd_proxy_ip_groups_id:3}),{statusCode:403})
  assert.equal(edit({pmd_proxy_ip:null,cb_pmd_proxy_ip_groups_id:2,pmd_mos_border_1:3.3,
    pmd_mos_border_2:4,pmd_cdr_custom_headers_id:18,pmd_detail:1}).length,6)
  assert.equal(edit({pmd_proxy_ip:'192.0.2.0/24\n198.51.100.1'}).length,1)
  for(const key of ['pmd_mos_border_1','pmd_mos_border_2','pmd_cdr_custom_headers_id']) {
    const incomplete={...proxy,values:{...proxy.values,[key]:null}}
    assert.throws(()=>parameterEdits(incomplete,body({pmd_detail:1},12)),{statusCode:400})
  }
})

test('proxy settings are independent of other report types and address catalog writes',()=>{
  const has=(table:string,keys:string[])=>table==='daily_reports' && keys.every(k=>proxyColumns.some(c=>c===k))
  const policy=parameterPolicy(has,k=>k==='pmd_detail')
  assert.deepEqual(policy?.types,[12])
  assert.equal(parameterPolicy((t,k)=>has(t,k) && !k.includes('pmd_cdr_custom_headers_id'),()=>true),undefined)
  assert.equal(parameterPolicy(has,()=>false),undefined)
  const limited={...proxy,ipGroups:undefined,proxyHeaders:[],fields:policy!.writable}
  assert.deepEqual(parameterEdits(limited,body({pmd_detail:1},12)),[{key:'pmd_detail',value:1}])
  assert.throws(()=>parameterEdits(limited,body({pmd_mos_border_1:4.1},12)),{statusCode:403})
  assert.throws(()=>parameterEdits({...proxy,revision:'2'.repeat(64)},body({pmd_detail:1},12)),{statusCode:409})
  assert.throws(()=>parameterEdits(rtp,body({pmd_detail:1},12)),{statusCode:409})
})

test('parameter requests isolate supported report types and reject invalid RTP values',()=>{
  for (const patch of [{},{owner_uid:8},{disable:0},{mos_side:4},{cc_interval_type:2},{mos_lt:5.1},
    {jitter_gt:-1},{delay_limit_ge:60},{one_way:true},{clipping_gt:1.5},{packets_lost_perc_gt:1.234},
    {silence_gt:101},{ip:'<b>invalid</b>'},{rtp_ip:'192.0.2.1/24'},{number:'X;1'},{cb_number_groups_id:-1}])
    assert.equal(parameterChange.safeParse({revision,type:1,patch}).success,false)
  for(const type of [12,14,18,113,116,999]) assert.throws(()=>body({mos_lt:2},type))
  assert.equal(parameterEdits(rtp,body({mos_lt:null,packets_lost_perc_gt:2.35,one_way:0,without_stream:1,
    mos_lqo_called_lt:4.1,pdd_gt:1,pdd_lt:4,number:'1001,22%',ip:'192.0.2.0/24'})).length,9)
})

test('RTP side, group visibility, delay confirmation and PDD use the merged state',()=>{
  for(const patch of [{mos_side:3},{rtp_ip:'192.0.2.1'},{delay_count_gt:1},{pdd_lt:5,pdd_gt:5}])
    assert.throws(()=>parameterEdits(rtp,body(patch)),{statusCode:400})
  assert.equal(parameterEdits(rtp,body({mos_side:3,rtp_ip:'192.0.2.0/24\n198.51.100.1'})).length,2)
  assert.equal(parameterEdits(rtp,body({mos_side:3,cb_rtp_ip_groups_id:2})).length,2)
  assert.throws(()=>parameterEdits(rtp,body({mos_side:3,cb_rtp_ip_groups_id:3})),{statusCode:403})
  assert.throws(()=>parameterEdits(rtp,body({cb_number_groups_id:2})),{statusCode:403})
  const partial={...rtp,values:{...rtp.values,delay_limit_ge:90}}
  assert.equal(parameterEdits(partial,body({delay_count_gt:0})).length,1)
  assert.throws(()=>parameterEdits(partial,body({mos_lt:3.2})),{statusCode:400})
  const confirmed=parameterChange.parse({revision,type:1,patch:{mos_lt:3.2},confirmIncompleteDelay:true})
  assert.equal(parameterEdits(partial,confirmed).length,1)
  assert.deepEqual(parameterPatch(1,{mos_side:3},{mos_side:2,rtp_ip:'192.0.2.1'}),{mos_side:2})
})

test('CCS and CPS preserve inactive values and respect stock interval limits',()=>{
  for (const type of [17,50]) {
    const values={cc_interval_type:3,cc_interval_count:30,cc_aggreg_type:0}
    const data={revision,type,fields:trafficColumns,values}
    for(const patch of [{cc_interval_type:4},{cc_interval_count:0},{cc_interval_count:10081},
      {cc_interval_agregation:101},{cc_interval_days_of_week:'1,1'},{mos_lt:3}]) assert.throws(()=>body(patch,type))
    assert.throws(()=>parameterEdits(data,body({cc_interval_agregation:10},type)),{statusCode:400})
    assert.equal(parameterEdits(data,body({cc_interval_days_of_week:'2,4,7'},type)).length,1)
    assert.equal(parameterEdits(data,body({cc_interval_type:1,cc_interval_count:10080,cc_interval_agregation:100},type)).length,3)
    assert.deepEqual(parameterPatch(type,values,{...values,cc_interval_type:2,cc_interval_days_of_week:'3'}),{cc_interval_type:2})
  }
})

test('report permissions, stale versions and per-column grants are enforced separately from scheduling',async()=>{
  const columns=Object.entries({
    daily_reports:['id','descr','private','owner_uid','owner_uid_custom_login','disable','report_type','last_run_at','timezone','report_last_days',...rtpColumns,...trafficColumns],
    daily_reports_users_groups:['daily_reports_id','type','user_id','group_id'],
    users:['can_reports_edit'],groups:['can_reports_edit'],cdr:['a_mos_xr_mult10','b_mos_xr_mult10'],
  }).flatMap(([source,keys])=>keys.map(col=>({source,col,can_update:['mos_lt','mos_xr_avg_lt','clipping_gt','cc_interval_count'].includes(col)?1:0})))
  const {parameters,schedule}=nativeReportTables(columns)
  assert.deepEqual(parameters?.types,[1,17,50])
  assert.deepEqual(parameters?.writable,['mos_lt','mos_xr_avg_lt','cc_interval_count'])
  assert.equal(schedule,undefined)
  assert.equal(nativeReportTables(columns.map(c=>({...c,can_update:0}))).parameters,undefined)
  assert.deepEqual(nativeReportTables(columns.filter(c=>c.col!=='cc_interval_agregation')).parameters?.types,[1])
  assert.throws(()=>parameterEdits({...rtp,fields:['mos_lt']},body({mos_side:1})),{statusCode:403})
  assert.throws(()=>parameterEdits({...rtp,revision:'2'.repeat(64)},body({mos_side:1})),{statusCode:409})
  const actor={id:'gui:2',provider:'voipmonitor',nativeActions:{reportParameters:parameters,reportDefinitions:true}} as Identity
  for(const method of ['GET','PUT']) {
    assert.deepEqual(apiRights('/api/native-report-parameters',method,{},false,false,actor),[])
    for (const change of [{pending:true},{provider:undefined},{numberMask:{}},{nativeActions:{reportDefinitions:true}}]) {
      const user={...actor,...change} as Identity
      assert.equal(apiRights('/api/native-report-parameters',method,{},false,false,user),null)
      await assert.rejects(nativeReportParameters(null as never,user,1),{statusCode:403})
    }
  }
})
