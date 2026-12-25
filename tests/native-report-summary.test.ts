import assert from 'node:assert/strict'
import test from 'node:test'
import { parameterChange,parameterPatch,type ReportParameters } from '../shared/nativeReportParameters.ts'
import { summaryColumns,summaryGroupLabels,summaryLayout,summaryMetricLabel,summaryMetrics,summarySortKeys } from '../shared/nativeReportSummary.ts'
import { parameterEdits,parameterPolicy } from '../server/utils/native-report-parameters.ts'

const revision='1'.repeat(64)
const metrics=summaryMetrics(()=>true,true,true)
const report:ReportParameters={revision,type:14,fields:summaryColumns,
  values:{cdr_sum_type:'sipcallerip',cdr_sum_columns:'acd_all,mos_all',cdr_sum_sort_by:'mos_all',cdr_sum_sort_dir:'DESC'},
  summary:{headers:[{key:'custom_header_1_1',name:'Department'}],metrics}}
const body=(patch:unknown)=>parameterChange.parse({revision,type:14,patch})

test('CDR summary offers the 24 stock groupings and 103 distinct metrics when available',()=>{
  assert.equal(Object.keys(summaryGroupLabels).length,24)
  for(const key of Object.keys(summaryGroupLabels)) assert.equal(body({cdr_sum_type:key}).type,14)
  assert.equal(metrics.length,103)
  assert.equal(new Set(metrics).size,103)
  for (const key of metrics) assert.notEqual(summaryMetricLabel(key,key=>key),key)
  assert.equal(summaryMetricLabel('mos_xr_avg_caller_perc99_all',key=>key),'MOS XR ср. A · P99')
  const core=summaryMetrics(()=>false,true,false)
  assert.ok(core.includes('asr_all') && core.includes('pdd_perc99_all'))
  assert.ok(!core.includes('hold_time') && !core.includes('response_time_100_all') && !core.includes('price_customer'))
  const limited=summaryMetrics(()=>true,false,false)
  assert.ok(!limited.includes('mos_all') && !limited.includes('rtcp_maxfr') && !limited.includes('price_operator'))
  assert.deepEqual(summarySortKeys(['cps_max','acd_all','cps_avg','duration_all']),['cnt_all','acd_all','duration_all'])
})

test('only active summary settings are written and empty values remain distinct from zero',()=>{
  const values=report.values
  for(const key of ['caller_group','called_group','sipcallerip_group','sipcalledip_group']) {
    assert.ok(summaryLayout(key).preferences)
    assert.equal(parameterEdits(report,body({cdr_sum_type:key,group_pref_type:'larger',group_pref_by_filter:1})).length,3)
  }
  for(const key of ['by_days','by_hours','by_minutes','number_of_calls']) {
    const changed={cdr_sum_type:key,cdr_sum_columns:'ner_all,acd_all',cdr_sum_sort_by:'cnt_all',cdr_sum_sort_dir:'ASC',cdr_sum_max_rows:10}
    const expected=key==='number_of_calls'?{cdr_sum_type:key}:{cdr_sum_type:key,cdr_sum_columns:'ner_all,acd_all'}
    assert.deepEqual(parameterPatch(14,values,{...values,...changed}),expected)
    assert.throws(()=>parameterEdits(report,body(changed)),{statusCode:400})
    assert.ok(parameterEdits(report,body(expected)).length)
  }
  assert.throws(()=>parameterEdits(report,body({group_pref_type:'smaller'})),{statusCode:400})
  for(const limit of [0,null,10000]) assert.deepEqual(parameterEdits(report,body({cdr_sum_max_rows:limit})),[{key:'cdr_sum_max_rows',value:limit}])
  assert.equal(parameterEdits(report,body({cdr_sum_columns:null,cdr_sum_sort_by:'cnt_all'})).length,2)
})

test('summary columns are ordered, bounded, and validated against current profile and sort choices',()=>{
  const change={cdr_sum_columns:'asr_all,ner_all,cps_max',cdr_sum_sort_by:'asr_all'}
  assert.equal(parameterEdits(report,body(change))[0]!.value,change.cdr_sum_columns)
  for (const patch of [{cdr_sum_type:'toString'},{cdr_sum_columns:'asr_all,asr_all'},{cdr_sum_columns:'x'},
    {cdr_sum_columns:'cnt_all'},{cdr_sum_columns:metrics.join(',')},{cdr_sum_sort_by:'cps_avg'},
    {cdr_sum_sort_dir:'asc'},{cdr_sum_max_rows:10001},{cdr_sum_max_rows:-1},{group_pref_type:'last'},
    {group_pref_by_filter:true},{owner_uid:8},{cc_interval_type:2},{mos_lt:3}]) assert.throws(()=>body(patch))
  assert.throws(()=>parameterEdits(report,body({cdr_sum_columns:'asr_all'})),{statusCode:400})
  assert.throws(()=>parameterEdits(report,body({cdr_sum_sort_by:'asr_all'})),{statusCode:400})
  assert.throws(()=>parameterEdits(report,body({cdr_sum_type:'custom_header_1_2'})),{statusCode:403})
  assert.equal(parameterEdits(report,body({cdr_sum_type:'custom_header_1_1'})).length,1)
  const limited={...report,summary:{headers:[],metrics:['asr_all','acd_all']}}
  assert.throws(()=>parameterEdits(limited,body({cdr_sum_columns:'asr_all',cdr_sum_sort_by:'asr_all'})),{statusCode:403})
  assert.throws(()=>parameterEdits(limited,body({cdr_sum_type:'custom_header_1_1'})),{statusCode:403})
  assert.equal(parameterEdits(limited,body({cdr_sum_max_rows:20})).length,1)
  assert.throws(()=>parameterEdits({...report,revision:'2'.repeat(64)},body(change)),{statusCode:409})
})

test('missing summary fields or grants leave the rest of the report editor independent',()=>{
  const has=(table:string,keys:string[])=>table==='daily_reports' && keys.every(k=>summaryColumns.some(c=>c===k))
  const policy=parameterPolicy(has,k=>k==='cdr_sum_max_rows')
  assert.deepEqual(policy?.types,[14])
  assert.equal(parameterPolicy(has,()=>false),undefined)
  assert.equal(parameterPolicy((t,k)=>has(t,k) && !k.includes('cdr_sum_type'),()=>true),undefined)
  assert.throws(()=>parameterEdits({...report,fields:policy!.writable},body({cdr_sum_type:'by_days'})),{statusCode:403})
})
