import test from 'node:test'
import assert from 'node:assert/strict'
import { diagnosticColumns, parameterChange, parameterPatch, type ReportParameters } from '../shared/nativeReportParameters.ts'
import { parameterEdits, parameterPolicy } from '../server/utils/native-report-parameters.ts'

const revision='1'.repeat(64)
const values={call_problems_type:'from_own_clients',call_problems_charts:1,call_problems_charts_3d:0,
  call_problems_charts_width:640,call_problems_charts_height:480,call_problems_charts_scale:1.2,
  call_problems_charts_3d_width:300,call_problems_charts_3d_height:300,call_problems_charts_3d_scale:0.5,
  call_problems_charts_left_aligned:1,call_problems_repeat_header:0}
const report:ReportParameters={type:116,revision,values,fields:diagnosticColumns}
const body=(patch:unknown)=>parameterChange.parse({revision,type:116,patch})
const edit=(patch:unknown)=>parameterEdits(report,body(patch))

test('call diagnostics validates type, chart flags, smallint dimensions and scale',()=>{
  for (const patch of [{call_problems_type:null},{call_problems_type:'unknown'},{call_problems_charts:true},
    {call_problems_charts_width:32768},{call_problems_charts_3d_height:0},{call_problems_charts_height:2.5},
    {call_problems_charts_scale:0.19},{call_problems_charts_3d_scale:4.01},{call_problems_repeat_header:2},
    {alerts_exclude_ids:'7'},{disable:0},{}]) assert.throws(()=>body(patch))
  assert.equal(edit({call_problems_type:'from_own_servers',call_problems_charts_width:32767,call_problems_charts_height:1,
    call_problems_charts_scale:4,call_problems_charts_3d:1,call_problems_charts_3d_scale:0.2}).length,6)
  assert.equal(edit({call_problems_type:'from_public_trunks',call_problems_charts_scale:null}).length,2)
  assert.throws(()=>parameterEdits({...report,values:{...values,call_problems_type:null}},
    body({call_problems_repeat_header:1})),{statusCode:400})
})

test('chart size and shared layout edits follow the resulting chart switches',()=>{
  const changes={call_problems_charts:0,call_problems_charts_width:512,call_problems_charts_3d_scale:1,
    call_problems_repeat_header:1,call_problems_charts_left_aligned:0}
  assert.deepEqual(parameterPatch(116,values,{...values,...changes}),{call_problems_charts:0})
  assert.throws(()=>edit(changes),{statusCode:400})
  assert.throws(()=>edit({call_problems_charts_3d_width:500}),{statusCode:400})
  assert.throws(()=>edit({call_problems_charts:0,call_problems_repeat_header:1}),{statusCode:400})
  assert.equal(edit({call_problems_charts:0,call_problems_charts_3d:1,call_problems_charts_3d_height:500,
    call_problems_repeat_header:1,call_problems_charts_left_aligned:0}).length,5)
})

test('diagnostic report parameters require stock columns and individual write grants',()=>{
  const writable=(key:string)=>key==='call_problems_charts'
  assert.equal(parameterPolicy((_,keys)=>!keys.includes('call_problems_type'),writable),undefined)
  const policy=parameterPolicy(()=>true,writable)!
  assert.deepEqual(policy.types,[116])
  assert.deepEqual(policy.writable,['call_problems_charts'])
  assert.throws(()=>parameterEdits({...report,fields:policy.writable},body({call_problems_charts_scale:null})),{statusCode:403})
})
