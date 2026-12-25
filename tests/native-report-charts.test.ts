import test from 'node:test'
import assert from 'node:assert/strict'
import { chartChanges, chartColumns, chartOutputColumns, chartPatch, moveChart, trendColumns, trendPatch, type ChartList, type ChartRow } from '../shared/nativeReportCharts.ts'
import { parameterChange, parameterPatch, type ReportParameters } from '../shared/nativeReportParameters.ts'
import { chartEdits, chartPolicy, chartReadColumns, intervalToken, trendReadColumns } from '../server/utils/native-report-charts.ts'
import { parameterEdits, parameterPolicy, scopeParameters } from '../server/utils/native-report-parameters.ts'

const rows:ChartRow[]=['cdr','register','message','sip_msg'].map((data_table,i)=>({
  id:i+1,data_table,description:'Test'+i,order_int:i+1,previous_period:0,chart_width:720,chart_height:310,enabled:1,use_cache:0,
}))
const charts:ChartList={rows,fields:chartColumns,latin1:true}
const revision='1'.repeat(64)
const values={send_pdf:1,chart_enable_shadow:1,chart_pdf_image_format:1,pdf_page_orientation:0}
const report:ReportParameters={revision,type:11,values,fields:chartOutputColumns,charts}
const body=(patch:unknown,charts?:unknown)=>parameterChange.parse({revision,type:11,patch,charts})

test('chart report keeps PDF settings while off and rejects invalid flags or an empty change',()=>{
  const after={...values,send_pdf:0,chart_pdf_image_format:2,pdf_page_orientation:1}
  assert.deepEqual(parameterPatch(11,values,after),{send_pdf:0})
  assert.throws(()=>parameterEdits(report,body({send_pdf:0,chart_pdf_image_format:2})),{statusCode:400})
  assert.equal(parameterEdits(report,body({chart_enable_shadow:0,chart_pdf_image_format:2,pdf_page_orientation:1})).length,3)
  for(const patch of [{},{send_pdf:true},{disable:0},{pdf_page_orientation:2},{chart_pdf_image_format:3},{mos_lt:2}])
    assert.throws(()=>body(patch))
  assert.throws(()=>body({},[]))
  assert.throws(()=>parameterEdits({...report,fields:[]},body({send_pdf:0})),{statusCode:403})
})

test('chart reordering renumbers rows and sends just changed fields, independently of report output',()=>{
  const moved=moveChart(rows,0,1)
  moved[1]!.chart_width=800
  const changes=chartChanges(rows,moved)
  assert.deepEqual(changes,[{id:2,patch:{order_int:1}},{id:1,patch:{order_int:2,chart_width:800}}])
  assert.deepEqual(parameterEdits(report,body({},changes)),[])
  assert.deepEqual(chartChanges(rows,moveChart(rows,0,-1)),[])
  assert.equal(chartEdits(charts,changes.map(c=>chartPatch.parse(c))).length,2)
  assert.throws(()=>parameterEdits({...report,revision:'2'.repeat(64)},body({},changes)),{statusCode:409})
})

test('chart fields are limited by parent, source, charset and column grants',()=>{
  const edit=(id:number,patch:unknown,list=charts)=>chartEdits(list,[chartPatch.parse({id,patch})])
  for (const id of [1,3]) assert.equal(edit(id,{use_cache:1}).length,1)
  for (const id of [2,4,99]) assert.throws(()=>edit(id,{use_cache:1}),{statusCode:403})
  assert.throws(()=>edit(1,{enabled:0},{...charts,fields:['order_int']}),{statusCode:403})
  assert.throws(()=>edit(1,{description:'График'}),{statusCode:400})
  assert.equal(edit(1,{description:'График'},{...charts,latin1:false}).length,1)
  assert.equal(edit(4,{chart_width:null,chart_height:null}).length,1)
  const repeated={id:1,patch:{order_int:3}}
  assert.throws(()=>chartEdits(charts,[repeated,repeated]),{statusCode:403})
  assert.throws(()=>chartEdits(undefined,[repeated]),{statusCode:403})
  for (const patch of [{},{config_chart:'x'},{daily_reports_id:5},{id:8},{data_table:'cdr'},{order_int:0},{enabled:2},
    {chart_width:32768},{chart_height:2.5},{description:'<b>'},{description:' '},{description:'x'.repeat(257)}])
    assert.throws(()=>body({},[{id:1,patch}]))
})

test('optional chart table and alert permissions do not affect report output grants',()=>{
  const meta=chartReadColumns.map(col=>({source:'daily_reports_charts',col,encoding:'latin1',can_update:Number(col==='enabled')}))
  const policy=chartPolicy(meta)
  assert.deepEqual(policy,{fields:['enabled'],latin1:true})
  assert.equal(chartPolicy(meta.filter(c=>c.col!=='daily_reports_id')),undefined)
  const has=(table:string,keys:string[])=>table==='daily_reports' && keys.every(k=>chartOutputColumns.some(c=>k===c))
  assert.deepEqual(parameterPolicy(has,k=>k==='send_pdf')?.types,[11])
  assert.equal(parameterPolicy(has,()=>false),undefined)
  assert.deepEqual(parameterPolicy(has,()=>false,policy)?.types,[11])
  assert.deepEqual(scopeParameters(parameterPolicy(()=>true,()=>true,policy),false)?.charts,policy)
})

test('3D chart intervals must be unambiguous top-level JSON strings',()=>{
  const raw='{"x":1234567890123456789,"typeTimeInterval" : "yesterday","series":["yesterday"]}'
  assert.deepEqual(intervalToken(raw),{value:'yesterday',text:'"typeTimeInterval" : "yesterday"'})
  for (const data of [null,'','invalid','{}','{"typeTimeInterval":"unknown"}','{"typeTimeInterval":true}',
    '{"item":{"typeTimeInterval":"last_7days"}}','{"typeTimeInterval":"this_hour","typeTimeInterval":"this_hour"}',
    '{"typeTimeInterval":"yesterday","item":{"typeTimeInterval":"yesterday"}}']) assert.equal(intervalToken(data),undefined)
})

test('3D chart scale, output and schedule-specific intervals are isolated from regular charts',()=>{
  const before:ChartRow={id:1,order_int:1,description:'MOS',enabled:1,chart_scale:.8,chart_width:350,chart_height:200,typeTimeInterval:'yesterday'}
  const list:ChartList={fields:trendColumns,rows:[before],schedule:'at',latin1:true}
  const edit=(patch:unknown,scope=list)=>chartEdits(scope,[trendPatch.parse({id:1,patch})])
  const changes=chartChanges([before],[{...before,chart_scale:2,typeTimeInterval:'last_3days'}])
  assert.deepEqual(changes,[{id:1,patch:{chart_scale:2,typeTimeInterval:'last_3days'}}])
  assert.equal(edit(changes[0]?.patch).length,1)
  assert.equal(edit({chart_scale:.5,typeTimeInterval:'last_6hours'},{...list,schedule:'every'}).length,1)
  assert.throws(()=>edit({typeTimeInterval:'last_6hours'}),{statusCode:400})
  assert.throws(()=>edit({typeTimeInterval:'last_7days'},{...list,schedule:'every'}),{statusCode:400})
  assert.throws(()=>edit({typeTimeInterval:'last_2days'},{...list,rows:[{...before,typeTimeInterval:null}]}),{statusCode:400})
  for(const patch of [{chart_scale:.49},{chart_scale:2.1},{use_cache:1},{previous_period:0},{config_chart:'{}'}])
    assert.throws(()=>edit(patch))
  assert.throws(()=>body({},changes))
  assert.throws(()=>parameterChange.parse({type:113,revision,patch:{chart_pdf_image_format:1}}))
  assert.equal(parameterChange.parse({type:113,revision,patch:{},charts:changes}).type,113)
})

test('3D reports depend on CDR statistics and separate chart grants',()=>{
  const meta=trendReadColumns.map(col=>({source:'daily_reports_cdr_trends_3d_charts',col,encoding:'latin1',
    can_update:Number(col==='config_chart' || col==='chart_scale')}))
  const trends=chartPolicy(meta,113)
  assert.deepEqual(trends,{fields:['chart_scale','typeTimeInterval'],latin1:true})
  assert.equal(chartPolicy(meta),undefined)
  assert.equal(parameterPolicy(t=>t!=='cdr_stat_values',()=>false,undefined,trends),undefined)
  const policy=parameterPolicy(()=>true,k=>k==='send_pdf',charts,trends)!
  assert.deepEqual(policy.types,[11,113,115])
  assert.equal(policy.columns.filter(key=>key==='send_pdf').length,1)
})
