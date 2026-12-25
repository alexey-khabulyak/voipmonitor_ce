import test from 'node:test'
import assert from 'node:assert/strict'
import { alertColumns, parameterChange, type ParameterValues, type ReportParameters } from '../shared/nativeReportParameters.ts'
import { alertCatalog, parameterEdits, parameterPolicy, scopeParameters } from '../server/utils/native-report-parameters.ts'

const revision='1'.repeat(64)
const options=[{id:7,name:'ASR'},{id:9,name:'Jitter'}]
function report(include:string|null='7',exclude:string|null=null):ReportParameters {
  const values:ParameterValues={alerts_include_ids:include,alerts_exclude_ids:exclude}
  return {type:114,revision,values,...alertCatalog(values,alertColumns,options)}
}
const body=(patch:unknown)=>parameterChange.parse({revision,type:114,patch})

test('alert selection requires readable ACLs, effective alert edit permission and at least one writable field',()=>{
  const writable=(key:string)=>key==='alerts_include_ids'
  const policy=parameterPolicy(()=>true,writable)
  assert.deepEqual(policy,{types:[114],columns:alertColumns,writable:['alerts_include_ids']})
  for (const table of ['alerts','alerts_users_groups','users','groups','daily_reports']) {
    assert.equal(parameterPolicy(t=>t!==table,writable),undefined)
  }
  assert.equal(parameterPolicy(()=>true,()=>false),undefined)
  assert.equal(scopeParameters(policy,true),policy)
  assert.equal(scopeParameters(policy,false),undefined)
  const rest=scopeParameters(parameterPolicy(()=>true,()=>true),false)!
  assert.ok(rest.types.includes(14) && !rest.types.includes(114))
  for (const key of alertColumns) assert.ok(!rest.columns.includes(key) && !rest.writable.includes(key))
})

test('alert lists keep order and allow overlap, direct clearing and single-column updates',()=>{
  const edit=(patch:unknown)=>parameterEdits(report(),body(patch))
  assert.deepEqual(edit({alerts_include_ids:'9,7',alerts_exclude_ids:'7'}),[
    {key:'alerts_include_ids',value:'9,7'},{key:'alerts_exclude_ids',value:'7'}])
  assert.deepEqual(edit({alerts_include_ids:null}),[{key:'alerts_include_ids',value:null}])
  assert.throws(()=>edit({alerts_include_ids:'7'}),{statusCode:400})
  assert.throws(()=>edit({alerts_exclude_ids:'7,11'}),{statusCode:403})
  assert.throws(()=>parameterEdits(report(),{...body({alerts_include_ids:null}),revision:'a'.repeat(64)}),{statusCode:409})
  for (const value of ['','9,9','7,','7, 9','07','0','-1','1.5','2147483648','a'.repeat(65536),[7],7]) {
    assert.throws(()=>body({alerts_include_ids:value}))
  }
  for(const patch of [{},{disable:1},{pmd_detail:0},{alerts_include_ids:'7',private:1}]) assert.throws(()=>body(patch))
})

test('a hidden or unrecognized alert freezes its entire list without blocking changes to the other list',()=>{
  for (const raw of ['7,12345','bad','7,7','0']) {
    const data=report(raw)
    assert.equal(data.values.alerts_include_ids,null)
    assert.deepEqual(data.alerts?.unavailable,['alerts_include_ids'])
    assert.deepEqual(data.fields,['alerts_exclude_ids'])
    assert.throws(()=>parameterEdits(data,body({alerts_include_ids:'9'})),{statusCode:403})
    assert.deepEqual(parameterEdits(data,body({alerts_exclude_ids:'9'})),[{key:'alerts_exclude_ids',value:'9'}])
  }
  assert.deepEqual(alertCatalog(report(null).values,alertColumns,[]).fields,[])
})
