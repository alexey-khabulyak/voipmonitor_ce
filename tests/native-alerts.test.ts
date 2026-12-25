import test from 'node:test'
import assert from 'node:assert/strict'
import { canVisit,type Identity } from '../shared/access.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { alertCommand,alertCondition,guiAlert,sipResponseTerms,triggered,type GuiAlert } from '../shared/nativeAlerts.ts'
import { alertFields,alertPlan,readAlert,responseMatch,type AlertRecord } from '../server/utils/native-alert-rule.ts'
import { DummyDriver,Kysely,MysqlAdapter,MysqlIntrospector,MysqlQueryCompiler } from 'kysely'

const rule:GuiAlert={kind:7,name:'ASR',threshold:90,disabled:true,private:true,code:'503',basis:'calldate',
  minCalls:0,connected:false,every:5,delay:0,group:3,addresses:['lab@example.invalid']}
function stored(r:GuiAlert) {
  return {...alertFields(r),id:1,owner_uid:8,linked:0,group_email:null,last_run_at:null,sentCount:0,lastSent:null,
    data_table:'cdr',select_sensors:'-1',send_if:0,group_by:'none',group_by_secondary:'none',use_user_restriction:1,
    maximum_oldest_cdr_hour:12} as AlertRecord
}

test('round trip the six GUI conditions and preserve delivery configuration',()=>{
  for(const kind of [2,5,7,15,16,54] as const) {
    const input={...rule,kind}
    assert.deepEqual(readAlert(stored(input)),input)
  }
  const row=stored(rule)
  assert.deepEqual(readAlert({...row,linked:'0'}),rule)
  assert.equal(readAlert({...row,linked:'1'}),null)
  assert.equal(row.asr_lt,90)
  assert.equal(row.cdr_gt,0)
  assert.equal(row.cb_email_groups_id,3)
  assert.equal(row.email,rule.addresses[0])
})

test('saved RTP incidents use strict quality thresholds without enabling partial edits',()=>{
  const db=new Kysely<object>({dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
    createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()}})
  const row={...stored(rule),alert_type:1,asr_lt:null,cdr_gt:null,time_basis:null,
    occurences_gt:2,mos_lt:3.5,jitter_gt:10,packets_lost_perc_gt:'1.50',one_way:1}
  const plan=alertPlan(row,{ip:new Map(),number:new Map()})
  assert.ok(plan?.rtp)
  const q=plan.rtp.condition.compile(db)
  assert.deepEqual(q.parameters,[35,1500,100])
  assert.match(q.sql,/mos_min_mult10.*< .* or .*packet_loss_perc_mult1000.*> .* or .*jitter_mult10.*> .* or .*a_saddr/)
  assert.equal(triggered(plan.rule,50,2),false)
  assert.equal(triggered(plan.rule,50,3),true)
  assert.equal(alertCommand.safeParse({action:'create',rule:plan.rule}).success,false)
  const sided=alertPlan({...row,mos_side:1,jitter_side:2,packets_lost_side:1},{ip:new Map(),number:new Map()})
  assert.ok(sided?.rtp)
  assert.match(sided.rtp.condition.compile(db).sql,/a_mos_min_mult10.*a_packet_loss_perc_mult1000.*b_avgjitter_mult10/)
  assert.notDeepEqual(sided.version,plan.version)
  for(const extra of [{mos_side:3},{occurences_perc_gt:3},{jitter_gt:'NaN'},{one_way:2}])
    assert.equal(readAlert({...row,...extra}),null)
})

test('never simplify an unsupported GUI condition or delivery method',()=>{
  for(const field of [{select_sensors:'1,2'},{linked:1},{config_filter_cdr:'{"key":1}'},{owner_uid_custom_login:2},
    {external_script:'test'},{group_by:'sip_dst'},{data_table:'message'},{send_if:1},{at_day_of_week:'2'},
    {suppress_repeating_alerts:1},{only_connected:1},{new_filter:1},{alert_type:99},{asr_lt:null},{pdd_lt:1}])
    assert.equal(readAlert({...stored(rule),...field}),null)
  assert.equal(readAlert({...stored({...rule,kind:2}),last_sip_response_num:'5xx'}),null)
  assert.equal(readAlert({...stored({...rule,kind:5}),max_or_avg:'avg'}),null)
})

test('native alert selectors preserve both call legs, sensor IDs, groups and the template',async()=>{
  const db=new Kysely<object>({dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
    createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()}})
  try {
    const groups={ip:new Map([[2,'192.0.2.0/24']]),number:new Map([[3,'123\n+456']])}
    const row={...stored(rule),select_sensors:'3,8',only_connected:1,group_by:'sip_dst',cb_ip_groups_id:2,
      cb_number_groups_id:3,number:'555',config_filter_cdr:'{"fsipresponse":503}'}
    const plan=alertPlan(row,groups)!
    const {sql,parameters}=plan.where.compile(db)
    assert.match(sql,/sipcallerip between .* or c.sipcalledip between/)
    assert.match(sql,/caller like .* or c.called like/)
    assert.match(sql,/lastSIPresponseNum=.*id_sensor in .*connect_duration is not null/s)
    assert.ok(parameters.includes('123%') && parameters.includes('555') && parameters.includes(503))
    assert.match(plan.group!.compile(db).sql,/sipcalledip/)
    const version=plan.version
    groups.number.set(3,'789')
    assert.notDeepEqual(alertPlan(row,groups)!.version,version)
    for (const patch of [{cb_ip_groups_id:1},{number:'bad'},{ip:'192.0.2.1/33'},{group_by:'other'},
      {group_by_secondary:'sip_src'},{config_filter_cdr:'{"unknown":true}'},{select_sensors:'-1,2'},{only_connected:2}])
      assert.equal(alertPlan({...row,...patch},groups),null)
  } finally {await db.destroy()}
})

test('strict comparisons for SIP, ASR, ACD, CPS, PDD and absence of calls',()=>{
  for(const kind of [2,5,7,16,54] as const) {
    const input={...rule,kind}
    assert.equal(triggered(input,12,90),false)
    assert.equal(triggered(input,12,91),![7,16].includes(kind))
    assert.equal(triggered(input,12,89),[7,16].includes(kind))
    assert.equal(triggered(input,0,null),false)
  }
  assert.equal(triggered({...rule,minCalls:5},5,50),false)
  assert.equal(triggered({...rule,kind:15},0,0),true)
  assert.equal(triggered({...rule,kind:15},1,1),false)
})

test('create disabled only, reject injected columns and require versions on every existing rule',()=>{
  const create=(r:object)=>alertCommand.safeParse({action:'create',rule:r}).success
  assert.ok(create(rule))
  for(const invalid of [{disabled:false},{owner_uid:4},{name:'A\nB'},{threshold:101},{every:0},{kind:15,threshold:0}])
    assert.equal(create({...rule,...invalid}),false)
  for(const action of ['preview','send','purge','delete','edit'])
    assert.equal(alertCommand.safeParse({action,id:1}).success,false)
})

test('native sent permission and edit permission are independent and grant no local APIs',()=>{
  const actor:Identity={id:'gui:8',name:'test',provider:'voipmonitor',pending:false,grants:['calls'],
    nativeActions:{auditMode:0,journals:'none',fax:false,uploadPcap:false,messageFile:false,alertSent:true}}
  const api=(method:string,a=actor,path='/api/native-alerts')=>apiRights(path,method,{},false,false,a)
  assert.equal(canVisit(actor,'/alerts'),true)
  assert.deepEqual(api('GET'),[])
  assert.equal(api('PUT'),null)
  actor.nativeActions!.alertEdit=true
  assert.deepEqual(api('PUT'),[])
  assert.equal(api('GET',actor,'/api/alerts'),null)
  assert.equal(api('POST',actor,'/api/alerts/purge'),null)
  assert.equal(api('PUT',{...actor,restricted:true}),null)
  assert.equal(api('GET',{...actor,provider:undefined}),null)
  assert.equal(canVisit({...actor,restricted:true},'/alerts'),false)
})

test('SIP response rules accept the GUI classes, exclusions and lists and count them like the journal filter',()=>{
  // GUI 2026.9.2.901 → Alerts → SIP response: "4 or 4XX", "481", "!200", "486,503,!200,5XX".
  assert.deepEqual(sipResponseTerms('4'),[{exclude:false,first:400,last:499}])
  assert.deepEqual(sipResponseTerms('4XX'),sipResponseTerms('4'))
  assert.deepEqual(sipResponseTerms(' 481 '),[{exclude:false,first:481,last:481}])
  assert.deepEqual(sipResponseTerms('486,503 !200, 5XX'),[
    {exclude:false,first:486,last:486},{exclude:false,first:503,last:503},
    {exclude:true,first:200,last:200},{exclude:false,first:500,last:599}])
  for(const text of ['','  ',',','5xx','5%','48X','48','7XX','0','99','1000','5XX!','!!200','200 OK','503;504','5XXX',
    Array(13).fill('503').join(','),'503,'+' '.repeat(255)])
    assert.equal(sipResponseTerms(text),null,text)
  assert.equal(sipResponseTerms(Array(12).fill('503').join(','))?.length,12)

  const base={...rule,kind:2 as const,threshold:3}
  for(const code of ['5','5XX','503,504','!200','486,503,!200,5XX']) {
    const row={...stored({...base,code}),last_sip_response_num:code}
    assert.equal(readAlert(row)?.code,code)
    assert.equal(alertFields(readAlert(row)!).last_sip_response_num,code)
    assert.ok(alertPlan(row,{ip:new Map(),number:new Map()}))
    assert.equal(guiAlert.safeParse({...base,code}).success,true)
  }
  assert.equal(guiAlert.parse({...base,code:' 5XX '}).code,'5XX')
  assert.equal(alertCondition({...base,code:'5XX,!503'}),'5XX,!503 > 3')
  for(const code of ['5xx','5%','',503 as unknown as string]) {
    assert.equal(guiAlert.safeParse({...base,code}).success,false)
    assert.equal(readAlert({...stored(base),last_sip_response_num:code}),null)
  }
  assert.equal(readAlert({...stored(base),last_sip_response_num:null}),null)
  // The pattern never leaks into another rule type.
  assert.equal(readAlert({...stored(rule),last_sip_response_num:'5XX'}),null)

  const db=new Kysely<object>({dialect:{createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
    createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler()}})
  const one=responseMatch('503').compile(db)
  assert.equal(one.sql,'((c.lastSIPresponseNum=?))')
  assert.deepEqual(one.parameters,[503])
  const mixed=responseMatch('486,5XX,!503,!4').compile(db)
  assert.equal(mixed.sql,'((c.lastSIPresponseNum=? or c.lastSIPresponseNum between ? and ?) and '+
    'not coalesce((c.lastSIPresponseNum=? or c.lastSIPresponseNum between ? and ?),0))')
  assert.deepEqual(mixed.parameters,[486,500,599,503,400,499])
  // Exclusions alone keep calls without any response.
  assert.equal(responseMatch('!200').compile(db).sql,'(not coalesce((c.lastSIPresponseNum=?),0))')
  assert.throws(()=>responseMatch('5%'),RangeError)
})
