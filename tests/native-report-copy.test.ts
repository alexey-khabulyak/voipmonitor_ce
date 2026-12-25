import assert from 'node:assert/strict'
import test from 'node:test'
import type { Identity } from '../shared/access.ts'
import { reportCopy } from '../shared/nativeReports.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { canCopyReports, nativeReportCopy } from '../server/utils/native-report-copy.ts'

const identity={id:'gui:7',provider:'voipmonitor',grants:[],nativeActions:{
  reportDefinitions:true,reportCreate:{privateOnly:false,admin:false},
}} as unknown as Identity
const path='/api/native-report-copy'
const revision='a'.repeat(64)

test('report duplication only accepts a description and a source revision',()=>{
  assert.equal(reportCopy.parse({name:' Monthly  ',revision}).name,'Monthly')
  for (const patch of [{name:''},{name:'<script>'},{name:'x'.repeat(256)},{revision:'bad'},
    {disable:0},{owner_uid:8},{private:0},{use_user_restriction:0},{last_run_at:null},{grants:[]}]) {
    assert.equal(reportCopy.safeParse({name:'New',revision,...patch}).success,false)
  }
})

test('duplicating a report requires native creation and definition access',async()=>{
  for (const method of ['GET','POST']) {
    assert.deepEqual(apiRights(path,method,{},false,false,identity),[])
    for (const change of [{provider:undefined},{pending:true},{numberMask:{}},{nativeActions:{reportDefinitions:true}},
      {nativeActions:{sentReports:true}},{nativeActions:{reportCreate:identity.nativeActions!.reportCreate}}]) {
      const actor={...identity,...change} as Identity
      assert.equal(apiRights(path,method,{},false,false,actor),null)
      await assert.rejects(nativeReportCopy(null as never,actor,1),{statusCode:403})
    }
  }
  assert.equal(apiRights(path,'PUT',{},false,false,identity),null)
  await assert.rejects(nativeReportCopy(null as never,{...identity,nativeActions:{
    reportDefinitions:true,reportCreate:{privateOnly:false,admin:true},
  }},1),{statusCode:403})
})

test('partial schema cannot grant access to copy report definitions',async()=>{
  const db={getExecutor:()=>({transformQuery:(query:unknown)=>query,compileQuery:()=>({}),
    executeQuery:async()=>({rows:[{source:'daily_reports',col:'descr',insertable:1}]})})}
  assert.equal(await canCopyReports(db as never,false),false)
})
