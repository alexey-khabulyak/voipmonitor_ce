import test from 'node:test'
import assert from 'node:assert/strict'
import { projectSensors,singleSensorEdit,unnumberedSensor } from '../server/utils/native-sensors.ts'
import { captureReloadTargets,decodeRule,encodeRule,linkedIds,overlappingRule,nativeCapture } from '../server/utils/native-capture.ts'
import { Kysely, DummyDriver, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import type { ServerIdentity } from '../server/utils/unrestricted.ts'
import { tables } from '../shared/capture.ts'
import { actionKeys,allowedKinds,stockChange } from '../shared/nativeCapture.ts'

const raw={pk:3,id:41,name:'Alpha',host:'192.0.2.1',port:5029,disabled:null}
const rights={add:true,edit:true,remove:true,skipped:0}
test('capture reload targets only enabled Managers and reports every skipped sensor by its public number',()=>{
  const rows=[raw,{...raw,id:42,pk:4,disabled:1},{...raw,id:43,pk:5,port:null}]
  const sensors=projectSensors(rows)
  assert.deepEqual(captureReloadTargets(rows,sensors),{enabled:[sensors[0]],skipped:[42,43]})
  assert.deepEqual(captureReloadTargets([raw],sensors.slice(0,1)).skipped,[])
  assert.throws(()=>captureReloadTargets(rows.slice(1),sensors.slice(1)),{statusCode:422})
  assert.throws(()=>captureReloadTargets([],[]),{statusCode:422})
  assert.throws(()=>captureReloadTargets(rows,sensors.slice(1)),{statusCode:409})
  assert.throws(()=>captureReloadTargets([raw],sensors),{statusCode:409})
  assert.throws(()=>captureReloadTargets([raw],sensors.slice(1,2)),{statusCode:409})
})
test('capture rule changes and native audit codes commit together, without storing rule contents',async()=>{
  const driver=new DummyDriver()
  const table=tables.domain,join=table+'_sensors'
  const meta=Object.entries({
    sensors:['id','id_sensor','name'],[join]:[table+'_id','sensor_id'],
    [table]:['id','enabled','note','changed_at','direction','domain','remove_at','disable_at',
      'no_permanent','natalias','natalias_inheritance','spool_2','script','mos_lqo',...actionKeys],
  }).flatMap(([tbl,cols])=>cols.map(col=>({tbl,col,actions:'select,insert,update',transactional:1,removable:1})))
  const actor:ServerIdentity={id:'gui:8',name:'tester',provider:'voipmonitor',pending:false,grants:['capture'],
    nativeActions:{captureMask:8,auditMode:2,journals:'none',fax:false,uploadPcap:false,messageFile:false}}
  const events:unknown[]=[]
  const fixture={id:7,enabled:1,domain:'private.example',note:'private note',direction:0,sip:1}
  const rule=decodeRule('domain',fixture,[])!
  let saved:typeof fixture|undefined,failAudit=false
  let query:{sql:string,parameters:readonly unknown[]}
  driver.rollbackTransaction=async()=>{events.push('rollback')}
  driver.commitTransaction=async()=>{events.push('commit')}
  const db=new Kysely<Schema>({
    dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>driver,
      createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()},
    plugins:[{transformQuery:({node})=>node,transformResult:async()=>{
      const {sql,parameters}=query
      if(sql.includes('information_schema.columns')) return {rows:meta}
      if(sql.includes('key_column_usage')) return {rows:[
        {child:join,parent:table,col:table+'_id',ref:'id',mode:'CASCADE'},
        {child:join,parent:'sensors',col:'sensor_id',ref:'id',mode:'RESTRICT'}]}
      if(sql.includes('from `'+table+'` order by')) return {rows:saved?[saved]:[]}
      if(sql.startsWith('insert into audit_log')) {
        events.push(parameters)
        if(failAudit) throw Error('private SQL')
      } else if(sql.startsWith('insert into')) saved=fixture
      else if(sql.startsWith('update ')) saved={...fixture,enabled:0}
      else if(sql.startsWith('delete from')) saved=undefined
      return {rows:[],insertId:7n,numAffectedRows:1n}
    }}],log:e=>{query=e.query},
  })
  try {
    let {revision}=await nativeCapture(db,actor)
    assert.deepEqual(events.splice(0),['commit'])
    const added=await nativeCapture(db,actor,{action:'save',revision,data:rule})
    assert.deepEqual(events.splice(0),[[8,'tester',101,null,null],'commit'])
    assert.equal(added.reload,false)
    await assert.rejects(nativeCapture(db,actor,{action:'reload',revision:added.revision}),{statusCode:403})
    assert.deepEqual(events.splice(0),['rollback'])
    await assert.rejects(nativeCapture(db,actor,{action:'remove',revision,id:7,kind:'domain'}),{statusCode:409})
    assert.deepEqual(events.splice(0),['rollback'])
    actor.nativeActions!.auditMode=1
    const edited=await nativeCapture(db,actor,{action:'save',revision:added.revision,id:7,data:{...rule,enabled:false}})
    assert.deepEqual(events.splice(0),[[8,'tester',103,null,null],'commit'])
    await nativeCapture(db,actor,{action:'remove',revision:edited.revision,id:7,kind:'domain'})
    assert.deepEqual(events.splice(0),[[8,'tester',102,null,null],'commit'])
    failAudit=true
    await assert.rejects(nativeCapture(db,actor,{action:'save',revision,data:rule}),{statusCode:503})
    assert.deepEqual(events.splice(0),[[8,'tester',101,null,null],'rollback'])
    saved=undefined
    actor.nativeActions!.auditMode=0
    await nativeCapture(db,actor,{action:'save',revision,data:rule})
    assert.deepEqual(events,['commit'])
  } finally {await db.destroy()}
})
test('native sensors use the CDR ID, not the GUI key, and never leak connection secrets',()=>{
  const record={...raw,remote_mysql_pass:'private'}
  const [sensor]=projectSensors([record])
  assert.deepEqual(sensor,{id:41,name:'Alpha',host:'192.0.2.1',port:5029,enabled:true})
  for(const row of [{disabled:1},{host:null},{port:0},{host:'invalid host'}])
    assert.equal(projectSensors([{...raw,...row}])[0]?.enabled,false)
  assert.ok(projectSensors([{...raw,host:'voice.example.test'}])[0]?.enabled)
  assert.deepEqual(projectSensors([{...raw,id:0}]),[])
  assert.equal(unnumberedSensor([raw]),null)
  assert.equal(unnumberedSensor([{...raw,id:null}])?.id,0)
  assert.equal(unnumberedSensor([{...raw,id:0,disabled:1}]),undefined)
  assert.equal(unnumberedSensor([{...raw,id:0},{...raw,id:null}]),undefined)
  assert.throws(()=>projectSensors([raw,{...raw,pk:7}]),{statusCode:409})
})
test('native registry supports only one authorized mutation, no ID reassignment',()=>{
  const list=projectSensors([raw])
  const changed=projectSensors([{...raw,name:'New'}])
  assert.equal(singleSensorEdit(list,changed,rights).action,'edit')
  assert.equal(singleSensorEdit([],list,rights).action,'add')
  assert.equal(singleSensorEdit(list,[],rights).action,'remove')
  assert.throws(()=>singleSensorEdit(list,[],{...rights,remove:false}),{statusCode:403})
  assert.throws(()=>singleSensorEdit(list,[{...list[0]!,id:42}],rights),{statusCode:409})
})
test('capture rights are a mask with a dedicated all flag',()=>{
  assert.deepEqual(allowedKinds(1),['ip','number','domain','header'])
  assert.deepEqual(allowedKinds(18),['ip','header'])
  for(const value of [0,3,-2,32,31]) assert.deepEqual(allowedKinds(value),[])
})
test('native rules retain direction, action variants and internal sensor keys',()=>{
  for(const kind of allowedKinds(1)) {
    const row={id:19,enabled:0,direction:1,domain:'example.invalid',ip:3221225984,mask:24,prefix:'123',
      header:'X-Test',content:'foo',content_type:'strict',rtp:2,wav:4,register:3,skip:0,note:'Test'}
    const rule=decodeRule(kind,row,[1,2])!
    assert.deepEqual(decodeRule(kind,{id:19,...encodeRule(rule)},[1,2]),rule)
    assert.equal(rule.actions.sip,null)
    assert.equal(rule.actions.skip,0)
    assert.equal(rule.actions.wav,4)
    if(kind==='ip') assert.equal(rule.value,'192.0.2.0/24')
  }
  assert.equal(decodeRule('number',{id:1,prefix:'123',fixed_len:5,enabled:0,sip:1},[]),null)
  assert.equal(decodeRule('header',{id:1,header:'X-Test',content:'a',content_type:'regexp',enabled:1,sip:1},[]),null)
})
test('ambiguous assignments are never treated as global',()=>{
  const l={ruleId:1,sensorId:2,other:null}
  const known=new Set([1,2])
  assert.deepEqual(linkedIds([l,{...l,sensorId:1}],known),[1,2])
  assert.deepEqual(linkedIds([],known),[])
  for(const rows of [[l,l],[{...l,sensorId:null}],[{...l,other:1}],[{...l,sensorId:42}]])
    assert.equal(linkedIds(rows,known),null)
})
test('duplicate conditions on disjoint sensors are valid, legacy list replacement is rejected',()=>{
  const rule=decodeRule('number',{id:1,prefix:'123',enabled:1,sip:1},[1])!
  assert.equal(overlappingRule(rule,{...rule,sensorIds:[2]}),false)
  assert.equal(overlappingRule(rule,{...rule,sensorIds:[]}),true)
  const payload={action:'save',revision:'a'.repeat(64),data:rule}
  assert.ok(stockChange.safeParse(payload).success)
  assert.equal(Object.keys(rule.actions).length,actionKeys.length)
  for(const data of [{...rule,sensorIds:[1,1]},{...rule,actions:{...rule.actions,script:1}},
    {...rule,actions:{...rule.actions,rtp:3}}]) assert.ok(!stockChange.safeParse({...payload,data}).success)
  assert.ok(!stockChange.safeParse({revision:1,action:'apply',rules:[]}).success)
})
