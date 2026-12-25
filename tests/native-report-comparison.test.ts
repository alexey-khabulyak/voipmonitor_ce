import test from 'node:test'
import assert from 'node:assert/strict'
import { comparisonEditor, editComparison } from '../server/utils/native-report-comparison.ts'
import { parameterChange } from '../shared/nativeReportParameters.ts'
import { parameterPolicy } from '../server/utils/native-report-parameters.ts'
import { comparisonChanges, comparisonPatch } from '../shared/nativeReportComparison.ts'

const raw='{"ip_side":"src","time_interval":"yesterday","limit":10,"view_whole_day":true,"columns":{"count_all":{"filter":"a,}\\\\b"},"count_connected":{"color":[1,2,3]}},"sort_by":"count_all","sort_dir":"DESC","extra":{"id":1234567890123456789,"value":"hidden"}}'
const metrics=['count_all','count_connected','asr']
const policy={writable:true,destination:true}
const read=(text=raw)=>comparisonEditor(text,policy,metrics)!
const edit=(patch:unknown,source=raw)=>editComparison(source,read(source),comparisonPatch.parse(patch))

test('comparison layout edits preserve nested options and exact unknown numbers, without returning filters',()=>{
  const editor=read()
  assert.doesNotMatch(JSON.stringify(editor),/hidden|filter|color|extra|123456789/)
  const after=edit({columns:['count_connected','asr','count_all'],ip_side:'dst',time_interval:'today',
    sort_dir:'ASC_diff_perc',sort_by:'count_connected',limit:7,view_whole_day:false})
  assert.ok(after.includes('"extra":{"id":1234567890123456789,"value":"hidden"}'))
  assert.deepEqual(JSON.parse(after).columns.count_all,JSON.parse(raw).columns.count_all)
  assert.deepEqual(JSON.parse(after).columns.count_connected.color,[1,2,3])
  assert.deepEqual(read(after).values.columns,['count_connected','asr','count_all'])
  assert.deepEqual(comparisonChanges(editor.values,{...editor.values,limit:null}),{limit:null})
  assert.deepEqual(comparisonChanges(editor.values,read().values),{})
  const legacy='{"columns":"count_all,count_connected","sort_by":"count_all","limit":10}'
  assert.equal(JSON.parse(edit({columns:['count_connected','count_all']},legacy)).columns,'count_connected,count_all')
})

test('comparison request restricts values, sort keys, edited fields and access',()=>{
  const revision='2'.repeat(64)
  for(const comparison of [{},{columns:['count_all','count_all']},{limit:-2},{chart_columns:0},
    {time_interval:'last_7days'},{config_chart:'bad'},{sort_dir:'manual'},{ip_side:'other'}])
    assert.throws(()=>parameterChange.parse({revision,type:115,comparison,patch:{}}))
  assert.equal(parameterChange.parse({revision,type:115,comparison:{limit:2},patch:{}}).type,115)
  assert.throws(()=>edit({sort_by:'asr'}),{statusCode:400})
  assert.throws(()=>edit({columns:['count_connected']}),{statusCode:400})
  assert.throws(()=>edit({columns:['count_all','price_customer']}),{statusCode:400})
  assert.throws(()=>edit({limit:10}),{statusCode:400})
  assert.throws(()=>edit({chart_height:200}),{statusCode:403})
  const limited=comparisonEditor(raw,{writable:true,destination:false},metrics)
  assert.equal(limited?.values.ip_side,undefined)
  assert.throws(()=>editComparison(raw,limited,{ip_side:'dst'}),{statusCode:403})
  assert.deepEqual(comparisonEditor(raw,{writable:false,destination:true},metrics)?.fields,[])
})

test('malformed or unsupported comparison objects remain untouched; capabilities follow existing tables',()=>{
  for (const text of ['{','null','[1]','{"limit":1,"limit":2}']) {
    assert.equal(comparisonEditor(text,policy,metrics),undefined)
    assert.throws(()=>edit({limit:7},text),{statusCode:403})
  }
  const unknown='{"columns":{"unknown":{"filter":"secret"}},"limit":10}'
  assert.equal(read(unknown).values.columns,undefined)
  assert.throws(()=>edit({columns:['asr']},unknown),{statusCode:403})
  assert.ok(edit({limit:2},unknown).includes('"unknown":{"filter":"secret"}'))
  const writable=(key:string)=>key==='cdr_trends_comp_chart_config'
  assert.equal(parameterPolicy(t=>t!=='cdr_stat_values',writable),undefined)
  const access=parameterPolicy(t=>t!=='cdr_stat_values_dst',writable)
  assert.deepEqual(access?.types,[115])
  assert.equal(access?.comparison?.destination,false)
})
