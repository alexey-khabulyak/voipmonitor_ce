import test from 'node:test'
import assert from 'node:assert/strict'
import { nativeAliasChange, aliasNameFits, aliasConflict } from '../shared/nativeAliases.ts'
import { nativeAliasDirectory, nativeAliasRights } from '../server/utils/native-aliases.ts'
import { nativeHostLookup, nativeHostLabels } from '../server/utils/native-ip-lookup.ts'
import type { Schema } from '../server/utils/db.ts'
import type { Kysely } from 'kysely'
import type { Identity } from '../shared/access.ts'

const rule = {id: 1, name: 'Common', color:'ff0000', ip:'192.0.2.1', mask:32, port:0, binding:null, sensor:null}

test('GUI mask zero matches a single host, network ports and noncanonical subnets follow getHostnames',()=>{
  const lookup=nativeHostLookup([
    {...rule,mask:0,binding:1,sensor:41},
    {...rule,id:2,name:'NetPort',ip:'198.51.100.0',mask:24,port:5060},
    {...rule,id:3,name:'Net',ip:'198.51.0.0',mask:16},
    {...rule,id:4,name:'HostMask',ip:'203.0.113.42',mask:24},
  ])
  assert.equal(lookup(41,rule.ip)?.name,'Common')
  assert.equal(lookup(41,'192.0.2.2'),undefined)
  assert.equal(lookup(9,rule.ip),undefined)
  assert.equal(lookup(9,'198.51.100.31',5060)?.name,'NetPort')
  assert.equal(lookup(9,'198.51.100.31:5061')?.name,'Net')
  assert.equal(lookup(9,'203.0.113.43')?.name,'HostMask')
  assert.equal(lookup(9,'203.0.113.0')?.name,'HostMask')
})

test('native IP Lookup edits are single-record changes with explicit, unique GUI sensor keys',()=>{
  const data={name:'Net',ip:'192.0.2.10',mask:24,port:5060,color:'',sensors:[9]}
  const edit={revision:'a'.repeat(64),action:'edit',id:1,data}
  assert.ok(nativeAliasChange.safeParse(edit).success)
  for(const patch of [{ip:'192.0.2.256'},{name:'<b>X'},{mask:33},{port:0},{sensors:[9,9]},{sensors:[0]},{location:{}},{id:2}])
    assert.equal(nativeAliasChange.safeParse({...edit,data:{...data,...patch}}).success,false)
  assert.equal(nativeAliasChange.safeParse({...edit,action:'delete'}).success,false)
  assert.equal(nativeAliasChange.safeParse({...edit,revision:''}).success,false)
  assert.equal(aliasConflict(data,{...data,ip:'192.0.2.30',sensors:[41,9]}),true)
  for (const patch of [{port:null},{mask:32},{ip:'192.0.3.10'},{sensors:[]},{sensors:[41]}])
    assert.equal(aliasConflict(data,{...data,...patch}),false)
  assert.equal(aliasNameFits('Тест',true),false)
  assert.equal(aliasNameFits('Тест',false),true)
  assert.equal(aliasNameFits('West',true),true)
})

test('native directory needs matching grants and transactional storage on both tables',async()=>{
  const columns=Object.entries({hostname:['id','ip','mask','name','color','port'],hostname_sensors:['hostname_id','sensor_id']})
    .flatMap(([source,cols])=>cols.map(col=>({source,col,encoding:'latin1',kind:'int',engine:'InnoDB',actions:'select,insert,update'})))
  const none={edit:false,delete:false,create:false}
  const both=['hostname','hostname_sensors']
  assert.deepEqual(nativeAliasRights(columns,[]).rights,{...none,create:true})
  assert.deepEqual(nativeAliasRights(columns,both).rights,{create:true,edit:true,delete:true})
  assert.deepEqual(nativeAliasRights(columns.map(c=>({...c,actions:'select'})),[]).rights,none)
  assert.deepEqual(nativeAliasRights(columns,['hostname']).rights,{...none,create:true})
  assert.deepEqual(nativeAliasRights(columns.map(c=>c.col==='name'?{...c,encoding:'unknown'}:c),both).rights,none)
  assert.deepEqual(nativeAliasRights(columns.map(c=>c.source==='hostname_sensors'?{...c,engine:'MyISAM'}:c),both).rights,none)
  const db={} as Kysely<Schema>
  const user:Identity={id:'gui:7',provider:'voipmonitor',name:'Lab',pending:false,grants:['aliases']}
  for (const patch of [{provider:undefined},{restricted:true},{pending:true},{grants:[]},{numberMask:'hidden' as const}])
    await assert.rejects(nativeAliasDirectory(db,{...user,...patch}),{statusCode:403})
})

test('native hostname lookup separates sensor bindings, port and network aliases',()=>{
  const lookup=nativeHostLookup([
    {...rule, name:'First', binding:1, sensor:41},
    {...rule, id:2, name:'Second', binding:2, sensor:9, color:'#0000FF'},
    {...rule, id:3, ip:'192.0.2.2'},
    {...rule, id:4, name:'Port', ip:'192.0.2.2', port:5060},
    {...rule, id:5, name:'Network', ip:'198.51.100.0',mask:24},
    {...rule, id:6, name:'Dangling', ip:'192.0.2.3', binding:6},
  ])
  assert.deepEqual(lookup(41,rule.ip,5060), {name:'First',color:'#ff0000'})
  assert.deepEqual(lookup(9,rule.ip),{name:'Second',color:'#0000FF'})
  for (const sensor of [null,3,41,9]) {
    if(sensor===null || sensor===3) assert.equal(lookup(sensor,rule.ip),undefined)
    assert.equal(lookup(sensor,'192.0.2.2:5060')?.name,'Port')
    assert.equal(lookup(sensor,'192.0.2.2',5061)?.name,'Common')
    assert.equal(lookup(sensor,'198.51.100.39:7000')?.name,'Network')
    assert.equal(lookup(sensor,'192.0.2.3'),undefined)
  }
  assert.equal(nativeHostLookup([rule,{...rule,id:7,name:'Other'}])(41,rule.ip),undefined)
})

test('a sensor rule wins over a common address, NULL mask and color retain a plain host name',()=>{
  const lookup=nativeHostLookup([
    {...rule,mask:null,color:null},
    {...rule,id:2,sensor:41,binding:2,name:'First'},
    {...rule,id:3,name:'Wide',ip:'198.51.0.0',mask:16},
    {...rule,id:4,name:'Narrow',ip:'198.51.100.0',mask:24},
  ])
  assert.equal(lookup(41,rule.ip)?.name,'First')
  assert.deepEqual(lookup(9,rule.ip),{name:'Common',color:''})
  assert.equal(lookup(null,'198.51.100.39')?.name,'Narrow')
})

test('native label enrichment never queries for a local, masked or simple profile',async()=>{
  let called=false
  const db=new Proxy({} as Kysely<Schema>,{get(){called=true;throw Error('unexpected lookup')}})
  const actor:Identity={id:'gui:7',name:'user',grants:['calls'],provider:'voipmonitor',pending:false}
  await nativeHostLabels(db,{...actor,provider:undefined})
  await nativeHostLabels(db,{...actor,grants:[]})
  await nativeHostLabels(db,{...actor,numberMask:'hidden'})
  await nativeHostLabels(db,{...actor,nativeActions:{simpleCdr:true,auditMode:0,fax:false,uploadPcap:false,journals:'none',messageFile:false}})
  assert.equal(called,false)
})
