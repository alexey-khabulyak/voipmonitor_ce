import test from 'node:test'
import assert from 'node:assert/strict'
import { nativeChange, sensorBindings, effectiveSensorCount, type NativeDirectory } from '../shared/nativeAccess.ts'
import { nativeEntries } from '../server/utils/native-access.ts'
import { assignBindings, bindingChanges, planBindings } from '../server/utils/native-bindings.ts'

const catalog=Array.from({length:21},(_,i)=>({id:i+1,number:41-i,name:'S'+i}))
const rights={add:true,remove:true,editDescription:true,editSensor:true,insertDescription:true,latin1:true}
const first={id:100,sensorId:1,description:'Office'}
const other={sensorId:2,description:''}
const edit={kind:'user',name:'test',id:7,enabled:true,email:null,group:1,revision:'a'.repeat(64),
  grants:[],captureRules:0,auditMode:0,bindings:[first,other]}

test('direct assignments coexist with inherited settings and use internal keys only',()=>{
  assert.ok(nativeChange.safeParse(edit).success)
  assert.equal(effectiveSensorCount([first,other],[first]),2)
  assert.equal(effectiveSensorCount([],[]),0)
  for(const rows of [[first,first],[other,other],[first,{...other,id:first.id}],
    [{...first,sensorId:0}],[{...first,user_id:9}],[{...first,description:'x'.repeat(257)}],
    catalog.map(s=>({sensorId:s.id,description:''}))]) {
    assert.equal(sensorBindings.safeParse(rows).success,false)
  }
  assert.throws(()=>bindingChanges([], [{sensorId:41,description:''}],catalog,rights),{statusCode:400})
})

test('incomplete or duplicated assignments never become an empty grant',()=>{
  const entries=nativeEntries([1,2,3,4,5].map(id=>({id,name:'g'+id})),false,new Set())
  const known=new Set([1,2])
  const link={id:100,owner:1,sensorId:1,description:'Office'}
  assignBindings(entries,[link,{...link,owner:2,sensorId:41},{...link,owner:3,sensorId:null},
    {...link,owner:4},{...link,owner:4,id:101}],known)
  assert.deepEqual(entries.map(row=>row.bindings),[[first],null,null,null,[]])
})

test('binding changes preserve the original row ID and check rights per changed column',()=>{
  const diff=(next:(typeof other & {id?:number})[],access=rights)=>bindingChanges([first],next,catalog,access)
  assert.deepEqual(diff([first]),{add:[],remove:[],update:[]})
  assert.deepEqual(diff([{...first,description:'West'}]).update,[{id:100,values:{description:'West'}}])
  assert.deepEqual(diff([{...first,sensorId:2}]).update,[{id:100,values:{sensor_id:2}}])
  assert.deepEqual(diff([{...first,description:''}]).update,[{id:100,values:{description:null}}])
  assert.deepEqual(diff([other]),{add:[other],remove:[first],update:[]})
  assert.throws(()=>diff([{...first,description:'Офис'}]),{statusCode:400})
  assert.throws(()=>diff([{...first,id:101}]),{statusCode:403})
  assert.throws(()=>diff([],{...rights,remove:false}),{statusCode:403})
  assert.throws(()=>diff([first,other],{...rights,add:false}),{statusCode:403})
  assert.throws(()=>diff([{...first,sensorId:2}],{...rights,editSensor:false}),{statusCode:403})
  assert.throws(()=>diff([{...first,description:'A'}],{...rights,editDescription:false}),{statusCode:403})
  assert.throws(()=>diff([first,{...other,description:'A'}],{...rights,insertDescription:false}),{statusCode:403})
  assert.deepEqual(diff([first,other],{...rights,insertDescription:false}).add,[other])
})

test('changing either side of the main group relationship respects the joint sensor limit',()=>{
  const user=nativeEntries([{id:7,username:'test',id_group:1}],true,new Set())[0]!
  const group=nativeEntries([{id:1,name:'Team'}],false,new Set())[0]!
  user.bindings=[first]
  group.bindings=catalog.slice(1).map(s=>({id:s.id,sensorId:s.id,description:''}))
  const directory={sensorCatalog:catalog,users:[user],groups:[group],
    rights:{user:{bindings:rights},group:{bindings:rights}}} as NativeDirectory
  assert.throws(()=>planBindings(nativeChange.parse(edit),user,directory),{statusCode:400})
  const team=nativeChange.parse({kind:'group',id:1,name:'Team',auditMode:0,captureRules:0,grants:[],
    enabled:true,bindings:group.bindings,revision:edit.revision})
  assert.throws(()=>planBindings(team,group,directory),{statusCode:400})
  group.bindings.pop()
  assert.ok(planBindings(nativeChange.parse(edit),user,directory))
  user.bindings=null
  assert.throws(()=>planBindings(nativeChange.parse(edit),user,directory),{statusCode:403})
})
