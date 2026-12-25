import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { registrationVersion } from '../server/utils/registration-feed.ts'
import { createRevisionFeed, historyDigest } from '../server/utils/journal-feed.ts'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Kysely, SqliteDialect, type RawBuilder } from 'kysely'
import type { Visibility } from '../shared/visibility.ts'
import { visibleRegisters } from '../server/utils/active-registers.ts'
import { registrationFilters } from '../server/utils/filters.ts'
import { maskedRegistration, parseRegistrations } from '../server/utils/registration-data.ts'
import { maskedRegistrationFiltersAllowed, registrationSql } from '../server/utils/registration-query.ts'
import { relatedCdr } from '../server/utils/number-mask.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { registrationKey, registrationAnchorSql, registrationTechnical, registrationTechnicalSql } from '../server/utils/registration-details.ts'

const rule: Visibility = { sensors:'1', ips:'192.0.2.0/24', numbers:'1001, +7495%', proxy:true, combine:'all' }
const time = '2026-12-17 01:00:00'
const now = Date.parse('2026-12-17T01:10:00Z')
const tags=[null,0,12,12,34,-1,12,null] as const
const devices = [
  [1,1,'1001','1002',3221225984,1],
  [2,1,'+749500','1002',1,3221226239],
  [3,2,'1001','1002',3221225984,1],
  [4,1,'1001','1002',3221226240,1],
  [5,1,'10010','1001',3221225984,1],
  [6,1,'','1001',3221225984,1],
  [7,1,'','',null,null],
] as const
const snapshot = {
  sensors: [1,2,3].map(id => ({ id, name:'sensor'+id })),
  failedIds: [3],
  rows: devices.map(([id,sensorId,to,from,src,dst]) => {
    const [row] = parseRegistrations(JSON.stringify([
      ['ID','to_num','from_num','sipcallerip','sipcalledip','sipcallerport','sipcalledport','calldate','state','digestusername','vlan'],
      [id,to,from,src,dst,5060,5060,time,1,'1001',tags[id]],
    ]))
    return { ...row!, sensorId, sensor:'sensor'+sensorId }
  }),
}

test('Manager snapshot stays shared while allowed sensors, failures and registration rows vary per session', () => {
  const hidden = visibleRegisters(snapshot,[rule])
  assert.deepEqual(hidden.sensors.map(s=>s.id),[1])
  assert.deepEqual(hidden.failedIds,[])
  assert.deepEqual(hidden.unavailable,[])
  assert.deepEqual(visibleRegisters(snapshot,[{...rule,sensors:'1, 3'}]).unavailable,['sensor3'])
  assert.throws(()=>visibleRegisters(snapshot,[{...rule,sensors:'3'}]),/unavailable/)
  assert.deepEqual(visibleRegisters(snapshot,[rule,{...rule,sensors:'2'}]).sensors,[])
  assert.deepEqual(visibleRegisters(snapshot,undefined).rows.map(r=>r.id),['1','2','3','4','5','6','7'])
})

test('Manager VLAN tags stay internal and invalid or missing values never become VLAN zero',()=>{
  const rows=[0,'0',null,undefined,'',false,'12.0',4095,'-1'].map((tag,i)=>{
    const data={ID:i,calldate:time,state:1,...(tag===undefined?{}:{vlan:tag})}
    return {...parseRegistrations(JSON.stringify([Object.keys(data),Object.values(data)]))[0]!,sensorId:1}
  })
  const source={...snapshot,rows}
  const get=()=>visibleRegisters(source,[{...rule,ips:'',numbers:'',vlans:[0]}])
  assert.deepEqual(get().rows.map(r=>r.id),['0','1'])
  assert.doesNotMatch(JSON.stringify(get()),/vlan/i)
  const before=registrationVersion(get(),now)
  rows[2]!.number='hidden'
  assert.equal(registrationVersion(get(),now),before)
  rows[0]!.number='changed'
  assert.notEqual(registrationVersion(get(),now),before)
})

test('masked registration rows and revisions only describe permitted visible fields', () => {
  const policies: Visibility[] = [{...rule,numberMask:'last4'}, {...rule,numberMask:'last2'}]
  const source = structuredClone(snapshot)
  const first = source.rows[0]!
  first.domain = first.agent = 'secret'
  const result = () => visibleRegisters(source,policies)
  const revision = () => historyDigest(registrationVersion(result(),now))
  const version = revision()
  assert.deepEqual(result().rows.map(r=>r.number),['****01','****00','****01'])
  assert.doesNotMatch(JSON.stringify(result().rows),/secret|1001|749500|capture|sip"/)
  assert.equal(first.username,'1001')
  first.agent = first.username = first.domain = 'changed'
  first.sip!.contactNumber = 'changed'
  assert.equal(revision(),version)
  first.state = 3
  assert.notEqual(revision(),version)
  for (const [number,masked] of [['+749500','****9500'],['1001','****01'],['123','****'],['tel:1001','****'],['','']] as const) {
    assert.equal(maskedRegistration({...first,number},'last4').number,masked)
    assert.equal(maskedRegistration({...first,number},'hidden').number,number ? '****' : '')
  }
})

test('technical overview selects only network, state and expiry data from Manager', () => {
  const active = { ...snapshot.rows[0]!, expires: 60, expiresAt: now + 1500, agent: 'private' }
  assert.deepEqual(registrationTechnical(active,now), {
    source:active.source, registrar:active.registrar, state:1, counter:null, expires:60, expiresAt:now+1500, remaining:2,
  })
  assert.equal(registrationTechnical(active,now+2000).remaining,0)
})

test('related CDRs expose only permitted fields and independently mask both numbers', () => {
  const base = { ID:'42', calldate:time, duration:12, lastSIPresponseNum:200 }
  const row = { ...base, caller:'+74951234567', called:'1001', callId:'private', agent:'private' }
  for (const [mode,caller,called] of [
    ['hidden','****','****'], ['last2','****67','****01'], ['last4','****4567','****01'],
    [undefined,row.caller,row.called],
  ] as const) assert.deepEqual(relatedCdr(row,mode),{...base, caller, called})
  assert.deepEqual(relatedCdr({...row,caller:null,called:'Alice'},'last4'),{...base,caller:null,called:'****'})
})

test('masked registration details require CDR rights for calls and reject PCAP and ambiguous tabs', () => {
  for (const view of ['active','history','failed']) {
    const allowed = registrationFilters.parse({view,source:'192.0.2',registrar:'5060',sensorId:'1',sort:'source'})
    assert.ok(maskedRegistrationFiltersAllowed(allowed))
    for (const key of ['search','number','username','domain','agent'])
      assert.ok(!maskedRegistrationFiltersAllowed({...allowed,[key]:'123'}))
    for (const sort of ['subscriber','agent'] as const)
      assert.ok(!maskedRegistrationFiltersAllowed({...allowed,sort}))
  }
  assert.deepEqual(apiRights('/api/registrations','GET',{},true,true),['registrations'])
  for (const query of [{},{tab:'overview'},{tab:'history'},{tab:'failed'}])
    assert.deepEqual(apiRights('/api/registrations/details','GET',query,true,true),['registrations'])
  assert.deepEqual(apiRights('/api/registrations/details','GET',{tab:'calls'},true,true),['registrations','calls'])
  for (const tab of ['other',['overview','calls'],['history','failed']])
    assert.equal(apiRights('/api/registrations/details','GET',{tab},true,true),null)
  assert.equal(apiRights('/api/registrations/pcap','GET',{tab:'overview'},true,true),null)
})

test('active registration notifications respect visibility, renewal, expiry, partial failure and recovery',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  let clock=now
  const rows=snapshot.rows.map(r=>({...r,expiresAt:now+30000}))
  const source={...snapshot,rows,failedIds:[] as number[]}
  const version=(scopes:Visibility[])=>registrationVersion(visibleRegisters(source,scopes),clock)
  const feed=createRevisionFeed('registrations.active',async scopes=>version(scopes),5)
  const events:string[]=[], all:string[]=[]
  const stop=feed(s=>events.push(s),[rule])
  const end=feed(s=>all.push(s))
  await setImmediate()
  const poll=async()=>{ t.mock.timers.tick(5);await setImmediate() }
  // A random revision can contain subscriber digits. Check each whole message
  // against the expected digest and reject any additional subscriber fields.
  const checkEvent=(index:number,available=true)=>{
    const channel='registrations.active'
    const expected=available ? {channel,available,revision:historyDigest(version([rule]))} : {channel,available}
    assert.deepEqual(JSON.parse(events[index]!),expected)
  }
  checkEvent(0)
  rows[2]!.expiresAt+=1000
  clock+=5000
  await poll()
  assert.equal(events.length,1)
  assert.equal(all.length,2)
  rows[0]!.expiresAt+=1000
  await poll()
  checkEvent(1)
  clock+=30000
  await poll()
  assert.equal(events.length,3)
  checkEvent(2)
  rows.shift()
  await poll()
  checkEvent(3)
  source.failedIds=[2]
  await poll()
  assert.equal(events.length,4)
  source.failedIds=[1]
  await poll()
  checkEvent(4,false)
  source.failedIds=[]
  await poll()
  assert.equal(events.length,6)
  checkEvent(5)
  stop();end()
})

test('active, archive and failure rows, totals and direct keys enforce the same policy before pagination', t => {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.function('inet_ntoa', x=>x)
  const db = new Kysely({ dialect:new SqliteDialect({database:sqlite}) })
  t.after(()=>db.destroy())
  function read<T>(query: RawBuilder<T>) {
    const {sql,parameters} = query.compile(db)
    return sqlite.prepare(sql).all(...parameters as (string|number)[])
  }
  sqlite.exec(`
    CREATE TABLE cdr_ua(id,ua);
    CREATE TABLE register_state(ID INTEGER,id_sensor INTEGER,to_num,from_num,sipcallerip INTEGER,sipcalledip INTEGER,
      created_at TEXT,ua_id,state,expires,counter,digestusername,to_domain,sipcallerport,sipcalledport,
      digestrealm,contact_num,contact_domain,fname,spool_index,vlan);
  `)
  const insert = sqlite.prepare('INSERT INTO register_state(ID,id_sensor,to_num,from_num,sipcallerip,sipcalledip,created_at,vlan) VALUES(?,?,?,?,?,?,?,?)')
  for (const device of devices) insert.run(...device,time,tags[device[0]])
  sqlite.exec('CREATE TABLE register_failed AS SELECT * FROM register_state')
  const scenarios: [Visibility[], number[]][] = [
    [[{...rule,ips:'',numbers:'',vlans:[12]}],[2,6]],
    [[{...rule,ips:'',numbers:'',vlans:[-1,0]}],[1,5]],
    [[{...rule,ips:'',numbers:'1001',vlans:[12]}],[6]],
    [[{...rule,ips:'',numbers:'1001',vlans:[12],combine:'any'}],[1,2,4,6]],
    [[{...rule,ips:'',numbers:'',vlans:[34],messageHeaders:[{key:'custom_header_1_1',level:0,pattern:'blue'}]}],[4]],
    [[{...rule,cdrHeaders:[{key:'custom_header_1_1',level:0,pattern:'red'}]}],[1,2,6]],
    [[rule],[1,2,6]],
    [[{...rule,combine:'any'}],[1,2,4,5,6]],
    [[rule,{...rule,ips:'',numbers:'1001'}],[1,6]],
    [[{...rule,ips:'',numbers:''}],[1,2,4,5,6,7]],
    [[{...rule,sensors:'',ips:'192.0.2.0',numbers:''}],[1,3,5,6]],
    [[{...rule,sensors:'',ips:'0.0.0.0/0',numbers:''}],[1,2,3,4,5,6]],
    [[rule,{...rule,sensors:'2'}],[]],
  ]
  for (const [scopes,ids] of scenarios) {
    assert.deepEqual(visibleRegisters(snapshot,scopes).rows.map(r=>Number(r.id)),ids)
    for (const view of ['history','failed']) {
      const query = registrationSql(registrationFilters.parse({view,page:2}),now,2,scopes)
      assert.equal(read(query.count)[0]!.total,ids.length)
      assert.deepEqual(read(query.rows).map(row=>row.id),ids.toReversed().slice(2,4))
      for (const [id,sensor] of devices) {
        const key = registrationKey.parse({view,id:String(id),sensorId:String(sensor),time})
        assert.equal(read(registrationAnchorSql(key,scopes)).length,Number(ids.includes(id)))
        assert.equal(read(registrationTechnicalSql(key,scopes)).length,Number(ids.includes(id)))
      }
    }
  }
  sqlite.exec('UPDATE register_state SET id_sensor=NULL WHERE ID=1')
  const key = registrationKey.parse({view:'history',id:'1',time})
  const unassigned = [{...rule,sensors:''}]
  assert.equal(read(registrationAnchorSql(key,[rule])).length,0)
  assert.equal(read(registrationTechnicalSql(key,[rule])).length,0)
  assert.equal(read(registrationAnchorSql(key,unassigned)).length,1)
  sqlite.exec("UPDATE register_state SET expires=0, state=1, digestusername='private', fname='private' WHERE ID=1")
  const [technical] = read(registrationTechnicalSql(key,unassigned))
  assert.deepEqual(Object.keys(technical!).sort(),['counter','expires','registrar','source','state'])
  assert.equal(technical!.state,6)
  assert.equal(technical!.expires,0)
  assert.equal(read(registrationTechnicalSql({...key,sensorId:1},unassigned)).length,0)
  assert.equal(read(registrationTechnicalSql({...key,time:'2026-12-17 01:00:01'},unassigned)).length,0)
  sqlite.exec("UPDATE register_failed SET counter=12, digestusername='private' WHERE ID=1")
  const [failed] = read(registrationTechnicalSql({...key,view:'failed',sensorId:1},[rule]))
  assert.equal(failed!.counter,12)
  assert.equal(failed!.state,2)
  assert.equal(failed!.expires,null)
  assert.equal(read(registrationAnchorSql(key,[{...rule,sensors:'2'}])).length,0)
})
