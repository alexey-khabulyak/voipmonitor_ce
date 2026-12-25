import { installRegexp } from './sql-regexp.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Kysely, SqliteDialect } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import type { DirectoryGroup } from '../shared/directories.ts'
import { filteredCalls } from '../server/utils/cdr-query.ts'
import { nativeTrunkSql } from '../server/utils/call-direction.ts'
import { templateGroups } from '../shared/cdrTemplates.ts'
import { callFilters } from '../server/utils/filters.ts'

test('reject invalid addresses, ports, identifiers, codes, ranges and duplicate fields', () => {
  for (const bad of [
    {callDirection:'both'}, {sourceIp:'1.2.3'}, {proxyIp:'256.1.1.1'}, {destinationIp:'::1'}, {sourcePort:'0'}, {destinationPort:'65536'},
    {cdrId:'18446744073709551616'}, {cdrId:'1.1'}, {callId:' '}, {callId:'x\ny'}, {sensorId:'-1'},
    {sipCode:'099'}, {sipCode:'700'}, {sipCode:'2xx'}, {durationMin:'10',durationMax:'9'},
    {talkMin:'-1'}, {talkMin:'10', talkMax:'0'}, {caller:['1','2']}, {uaB:'a'.repeat(513)},
  ]) assert.equal(callFilters.safeParse(bad).success, false, JSON.stringify(bad))
  assert.equal(callFilters.parse({cdrId:'18446744073709551615'}).cdrId, '18446744073709551615')
})

test('native Direction by trunk matches GUI listing, overlapping selections and missing IPs',async()=>{
  const sqlite=new DatabaseSync(':memory:')
  const db=new Kysely<Schema>({dialect:new SqliteDialect({database:sqlite})})
  try {
    sqlite.exec('CREATE TABLE cdr(ID INTEGER, calldate TEXT, sipcallerip INTEGER, sipcalledip INTEGER, id_sensor INTEGER)')
    const insert=sqlite.prepare("INSERT INTO cdr VALUES (?, '2026-12-17 10:00:00', ?, ?, ?)")
    const pairs=[[1,2],[2,1],[1,3],[3,1],[1,4],[4,1],[3,4],[2,3],[2,2],[1,1],[4,5],[5,4],[10,2],[2,10],[3,3],
      [null,1],[1,null],[null,2],[2,null],[null,null]] as const
    const ip=(n:number|null)=>n===null?null:3221225984+n
    pairs.forEach(([a,b],i)=>insert.run(i+1,ip(a),ip(b),1+i%2))
    const directories=new Map<string,DirectoryGroup>()
    function group(id:number,entry:string,trunk:boolean,server=false) {
      const key='gui:ip:'+id
      directories.set(key,{kind:'ip',id:key,name:'Group '+id,entries:['192.0.2.'+entry],trunk,server})
    }
    function read(extra:object={},sensors='') {
      const nativeTrunks=nativeTrunkSql(directories)
      const filters={...callFilters.parse(extra),directories,nativeTrunks}
      const query=filteredCalls(db,filters,Date.parse('2026-12-17T11:00:00Z'),undefined,
        [{sensors,ips:'',numbers:'',proxy:false,combine:'all'}]).select('cdr.ID').orderBy('cdr.ID')
      const column=nativeTrunks.column()
      const sql=(column?query.select(column.as('direction')):query).compile()
      return sqlite.prepare(sql.sql).all(...sql.parameters as (string|number)[])
    }
    const ids=(callDirection:string,sensors='')=>read({callDirection},sensors).map(r=>r.ID)
    const all=pairs.map((_,i)=>i+1)
    for (const dir of ['inbound','outbound','internal']) assert.deepEqual(ids(dir),all)
    group(2,'2',false,true)
    assert.deepEqual(ids('outbound'),all)
    assert.equal(nativeTrunkSql(directories).column(),undefined)
    group(1,'1',true)
    group(3,'4',true)
    group(4,'5',false)
    group(5,'8/30',true)
    assert.deepEqual(ids('inbound'),[1,3,5,6,10,11,13,17])
    assert.deepEqual(ids('outbound'),[2,4,5,6,7,10,12,14,16])
    assert.deepEqual(ids('internal'),[8,9,15])
    assert.deepEqual(ids('inbound','2'),[6,10])
    assert.deepEqual(read({sourceGroup:'gui:ip:1',callDirection:'outbound'}).map(r=>r.ID),[5,10])
    assert.deepEqual(read().map(r=>r.direction),[
      'inbound','outbound','inbound','outbound','inbound','outbound','outbound','internal','internal','inbound',
      'inbound','outbound','inbound','outbound','internal','outbound','inbound','internal','internal','internal'])
    group(6,'1',false,true)
    group(7,'2',true)
    assert.deepEqual(ids('inbound'),[1,2,3,5,6,8,9,10,11,13,14,17,19])
    assert.deepEqual(ids('outbound'),[1,2,4,5,6,7,9,10,12,13,14,16,18])
    assert.deepEqual(ids('internal'),[15])
    // The column uses the first matching entry. The filters still match both sides.
    directories.clear()
    group(1,'4',true)
    group(2,'1',true)
    assert.deepEqual(read().slice(4,6).map(r=>r.direction),['outbound','inbound'])
    directories.delete('gui:ip:2')
    const first=directories.get('gui:ip:1')!
    first.entries.push('192.0.2.1')
    assert.deepEqual(read().slice(4,6).map(r=>r.direction),['outbound','inbound'])
    first.entries.reverse()
    assert.deepEqual(read().slice(4,6).map(r=>r.direction),['inbound','outbound'])
    first.entries.unshift('192.0.2.0/29')
    assert.deepEqual(read().slice(4,6).map(r=>r.direction),['inbound','inbound'])
    assert.ok(ids('outbound').includes(5))
  } finally { await db.destroy() }
})

test('CDR search keeps each leg once, respects both key parts, SIP header case, nulls and zero', async () => {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.function('char_length', value => value == null ? null : String(value).length)
  installRegexp(sqlite)
  sqlite.exec(`
    CREATE TABLE cdr(ID TEXT, calldate TEXT, caller TEXT, called TEXT, callername TEXT, caller_domain TEXT,
      called_domain TEXT, sipcallerip INTEGER, sipcalledip INTEGER, sipcallerport INTEGER, sipcalledport INTEGER,
      a_ua_id INTEGER, b_ua_id INTEGER, lastSIPresponse_id INTEGER, lastSIPresponseNum INTEGER,
      id_sensor INTEGER, duration INTEGER, connect_duration INTEGER);
    INSERT INTO cdr VALUES
      ('1','2026-12-17 10:00:00','001','002','A%B','a.test','b.test',3221225985,3221225986,5070,5060,1,2,1,200,1,12,0),
      ('2','2026-12-17 10:00:00','002','001','AXB','b.test','a.test',3221225986,3221225985,5060,5070,2,1,2,486,2,5,NULL);
    ALTER TABLE cdr ADD COLUMN max_retransmission_invite INTEGER;
    UPDATE cdr SET max_retransmission_invite=2 WHERE ID='2';
    CREATE TABLE cdr_sip_request(id INTEGER, request TEXT);
    INSERT INTO cdr_sip_request VALUES (1,'INVITE'),(2,'BYE');
    CREATE TABLE cdr_siphistory(cdr_ID TEXT,calldate TEXT,SIPrequest_id INTEGER,SIPresponse_id INTEGER);
    INSERT INTO cdr_siphistory VALUES ('1','2026-12-17 10:00:00',1,NULL),('1','2026-12-17 10:00:00',1,NULL),
      ('1','2026-12-17 10:00:00',NULL,1),('1','2026-12-17 10:00:00',NULL,3),
      ('2','2026-12-17 10:00:00',NULL,2),('2','2026-12-16 10:00:00',1,NULL);
    CREATE TABLE cdr_dtmf(cdr_ID TEXT,calldate TEXT);
    INSERT INTO cdr_dtmf VALUES ('1','2026-12-17 10:00:00'),('1','2026-12-17 10:00:00'),('2','2026-12-16 10:00:00');
    CREATE TABLE cdr_ua(id INTEGER, ua TEXT);
    INSERT INTO cdr_ua VALUES (1,'phone_1'),(2,'phoneX1');
    CREATE TABLE cdr_sip_response(id INTEGER,lastSIPresponse TEXT);
    INSERT INTO cdr_sip_response VALUES (1,'200 OK'),(2,'486 Busy'),(3,'183 Session Progress');
    CREATE TABLE cdr_next(cdr_ID TEXT,calldate TEXT,fbasename TEXT,"custom_header__Call-ID" TEXT);
    INSERT INTO cdr_next VALUES ('1','2026-12-17 10:00:00','replaced','Ab/C@domain'),
      ('2','2026-12-17 10:00:00','guess',NULL),('2','2026-12-16 10:00:00','old','Ab/C@domain');
    ALTER TABLE cdr_next ADD COLUMN custom_header1 TEXT;
    UPDATE cdr_next SET custom_header1='dev-01' WHERE cdr_ID='1';
    ALTER TABLE cdr_next ADD COLUMN "custom_header__X-Team" TEXT;
    UPDATE cdr_next SET "custom_header__X-Team"='  East:7  ' WHERE cdr_ID='1';
    UPDATE cdr_next SET "custom_header__X-Team"='East:7' WHERE calldate LIKE '2026-12-16%';
    CREATE TABLE cdr_next_1(cdr_ID TEXT,calldate TEXT,custom_header_1 TEXT,custom_header_2 TEXT);
    INSERT INTO cdr_next_1 VALUES ('1','2026-12-17 10:00:00','West',NULL),
      ('2','2026-12-17 10:00:00','Bearer private','West'),('2','2026-12-16 10:00:00','West',NULL);
    CREATE TABLE cdr_proxy(cdr_ID TEXT,calldate TEXT,dst INTEGER);
    INSERT INTO cdr_proxy VALUES ('1','2026-12-17 10:00:00',3221225987),('1','2026-12-17 10:00:00',3221225987),
      ('2','2026-12-16 10:00:00',3221225987);
  `)
  const db = new Kysely<Schema>({ dialect: new SqliteDialect({ database: sqlite }) })
  try {
    const headers = new Map([['call-id','custom_header__Call-ID'],['x-voipmonitor-custom1','custom_header1'],['x-team','custom_header__X-Team']])
    let idField:'n.custom_header__Call-ID'|'n.fbasename'='n.custom_header__Call-ID'
    const base = callFilters.parse({})
    const joins = (extra = {}, groups?: ReturnType<typeof templateGroups.parse>) =>
      filteredCalls(db, { ...base,...extra },Date.now(),groups).select('cdr.ID').compile().sql.match(/left join [^ ]+/g) ?? []
    assert.deepEqual(joins(),[])
    assert.deepEqual(joins({uaARule:'abc'}),['left join "cdr_ua"'])
    assert.deepEqual(joins({sipText:'Busy'}),['left join "cdr_sip_response"'])
    assert.deepEqual(joins({callId:'abc'}),['left join "cdr_next"'])
    assert.deepEqual(joins({},templateGroups.parse([{hours:1,number:'',sip:'all',uaB:'desk'},{hours:24,number:'',sip:'all',callId:'x'}])),
      ['left join "cdr_ua"', 'left join "cdr_next"'])
    const rows = filteredCalls(db,base,Date.now(),undefined,undefined,'rows').select('cdr.ID').compile()
    assert.equal(rows.sql.match(/left join/g)?.length,4)
    async function ids(params: Record<string, string>) {
      const query = filteredCalls(db, {...callFilters.parse(params),headers,idField}, Date.parse('2026-12-17T11:00:00Z'))
        .select('cdr.ID').orderBy('cdr.ID').compile()
      const rows = sqlite.prepare(query.sql).all(...query.parameters as (string | number)[])
      return rows.map(row => row.ID)
    }
    assert.deepEqual(await ids({ number:'001' }), ['1','2'])
    assert.deepEqual(await ids({ number:'00' }), ['1','2'])
    const plan=(input:object)=>filteredCalls(db,callFilters.parse(input),Date.now()).select('cdr.ID').compile().sql
    assert.match(plan({callId:'Ab/C@domain'}),/"n"\."fbasename" = \? and hex\("n"\."fbasename"\) = hex\(\?\)/)
    assert.doesNotMatch(plan({callId:'тест'}),/"fbasename" = \?/)
    assert.match(plan({callerRule:'001%'}),/cdr\.caller like \? escape '='/)
    assert.match(plan({numberRule:'001'}),/cdr\.called like \? escape '='/)
    for(const callerRule of ['%001','R(^00)','!001%','тест'])
      assert.doesNotMatch(plan({callerRule}),/cdr\.caller like \? escape '='/)
    const first = {caller:'001',called:'002',callerName:'%',callerDomain:'a.',calledDomain:'b.',
      sourceIp:'192.0.2.1',destinationIp:'192.0.2.2',sourcePort:'5070',destinationPort:'5060',proxyIp:'192.0.2.3',
      uaA:'_',uaB:'X',sipText:'OK',sipCode:'200',cdrId:'1',sensorId:'1',callId:'Ab/C@domain',
      durationMin:'12',durationMax:'12',talkMin:'0',talkMax:'0'}
    assert.deepEqual(await ids(first), ['1'])
    for (const key of ['caller','called','callerName','uaA','uaB','sensorId','proxyIp','talkMax','callId'] as const)
      assert.deepEqual(await ids({[key]:first[key]}), ['1'], key)
    assert.deepEqual(await ids({called:'001', sip:'4', sipText:'Busy'}), ['2'])
    for (const callId of ['ab/C@domain','replaced','guess']) assert.deepEqual(await ids({callId}), [])
    assert.deepEqual(await ids({durationMin:'13'}), [])
    assert.deepEqual(await ids({numberRule:'00%,!001'}), [])
    assert.deepEqual(await ids({numberRule:'002,!004'}), ['1','2'])
    assert.deepEqual(await ids({callerRule:'001,003', calledRule:'!001'}), ['1'])
    assert.deepEqual(await ids({callerRule:'R(^0[0-9]{2}$),!002'}), ['1'])
    assert.deepEqual(await ids({uaARule:'phone_1', codeRule:'2%,4%'}), ['1'])
    assert.deepEqual(await ids({customRule:'dev%'}), ['1'])
    assert.deepEqual(await ids({customRule:'!dev%'}), ['2'])
    headers.set('x-team#1','custom_header_1')
    headers.set('x-team#2','custom_header_2')
    assert.deepEqual(await ids({headerRule:'X-Team#1:we%'}), ['1'])
    assert.deepEqual(await ids({headerRule:'X-Team#1:!east%'}), ['1'])
    assert.deepEqual(await ids({headerRule:'X-Team#1:!West'}), [])
    assert.deepEqual(await ids({headerRule:'X-Team#2:West'}), ['2'])
    assert.deepEqual(await ids({headerRule:'X-Team:East:7'}), ['1'])
    assert.deepEqual(await ids({headerRule:'x-team:east%,!west%'}), ['1'])
    assert.deepEqual(await ids({headerRule:'X-Team:!East%'}), [])
    assert.deepEqual(await ids({headerRule:'X-VoipMonitor-Custom1:dev%'}), ['1'])
    assert.deepEqual(await ids({headerRule:'Call-ID:R(^Ab/C)'}), ['1'])
    assert.deepEqual(await ids({headerRule:'Call-ID:R(^ab/C)'}), [])
    for (const value of ['  ', 'Basic abc', 'SIP Bearer abc', 'DTMF: 1234', 'token:7', 'cookie', 'a\n', '\tEast', 'x'.repeat(256)]) {
      sqlite.prepare('update cdr_next set "custom_header__X-Team"=?').run(value)
      assert.deepEqual(await ids({headerRule:'X-Team:%'}), [])
      assert.deepEqual(await ids({headerRule:'X-Team:!none'}), [])
    }
    assert.deepEqual(await ids({method:'INVITE',methodMin:'2',methodMax:'2',responseRule:'183%'}), ['1'])
    assert.deepEqual(await ids({responseRule:'1%,2%,!183%'}), [])
    assert.deepEqual(await ids({method:'INVITE',methodMax:'0',responseRule:'%Busy'}), ['2'])
    assert.deepEqual(await ids({inviteMin:'1',inviteMax:'2'}), ['2'])
    assert.deepEqual(await ids({inviteMax:'0',dtmfMin:'2'}), ['1'])
    assert.deepEqual(await ids({dtmfMax:'0'}), ['2'])
    const relative = {number:'001', sip:'2', hours:1}
    const fixed = {number:'',sip:'all',from:'2026-12-17T10:00:00Z',to:'2026-12-17T10:00:01Z'}
    function union(groups: unknown[], extra = {}, now = '2026-12-17T11:00:00Z') {
      const q = filteredCalls(db, callFilters.parse(extra), Date.parse(now), templateGroups.parse(groups))
        .select('cdr.ID').orderBy('cdr.ID').compile()
      return sqlite.prepare(q.sql).all(...q.parameters as (string|number)[]).map(r=>r.ID)
    }
    const ip = '8551adeb-ec3b-42da-bb59-ab92272c1137', phone = '0896273a-e56a-4819-b594-1c52adcf9eb3'
    const domain = '6acac65c-c750-4b55-b1e3-aa2029ed13e6'
    const directories = new Map<string,DirectoryGroup>([
      [domain,{id:domain,name:'domains',kind:'domain',entries:['A.Test.','192.0.2.1']}],
      [ip,{id:ip,name:'ip',kind:'ip',entries:['192.0.2.0/31','203.0.113.1']}],
      [phone,{id:phone,name:'phone',kind:'number',entries:['001','4%']}],
    ])
    function byGroups(extra:object, alternatives?:object[], sensors='') {
      const q = filteredCalls(db, { ...callFilters.parse(extra),directories }, Date.parse('2026-12-17T11:00:00Z'),
        alternatives && templateGroups.parse(alternatives), [{ sensors,ips:'',numbers:'',proxy:false,combine:'all' }])
        .select('cdr.ID').orderBy('cdr.ID').compile()
      return sqlite.prepare(q.sql).all(...q.parameters as (string|number)[]).map(r=>r.ID)
    }
    const trunk = directories.get(ip)!
    const server = {id:'office',name:'office',kind:'ip' as const,server:true,entries:['192.0.2.2']}
    assert.deepEqual(byGroups({callDirection:'unknown'}),['1','2'])
    trunk.trunk=true
    directories.set(server.id,server)
    assert.deepEqual(byGroups({callDirection:'inbound'}),['1'])
    assert.deepEqual(byGroups({callDirection:'outbound'}),['2'])
    assert.deepEqual(byGroups({callDirection:'inbound'},undefined,'2'),[])
    assert.deepEqual(byGroups({callDirection:'internal'}),[])
    assert.deepEqual(byGroups({sourceGroup:ip,callDirection:'outbound'}),[])
    assert.deepEqual(byGroups({},[{...fixed,callDirection:'inbound'},{...fixed,callDirection:'outbound'}]),['1','2'])
    assert.deepEqual(byGroups({callDirection:'outbound'},[{...fixed,callDirection:'inbound'}]),[])
    const shared = {id:'lan',name:'LAN',kind:'ip' as const,entries:['192.0.2.0/24','192.0.2.0/30']}
    directories.set(shared.id,shared)
    assert.deepEqual(byGroups({callDirection:'inbound'}),['1'])
    Object.assign(shared,{trunk:true,server:true})
    assert.deepEqual(byGroups({callDirection:'unknown'}),['1','2'])
    assert.deepEqual(byGroups({callDirection:'outbound'}),[])
    directories.delete(server.id)
    directories.delete(ip)
    Object.assign(shared,{trunk:false,server:false})
    assert.deepEqual(byGroups({callDirection:'internal'}),['1','2'])
    directories.delete(shared.id)
    assert.deepEqual(byGroups({callDirection:'internal'}),['1','2'])
    sqlite.exec("UPDATE cdr SET sipcallerip=NULL WHERE ID='1'")
    assert.deepEqual(byGroups({callDirection:'unknown'}),['1'])
    assert.deepEqual(byGroups({callDirection:'internal'}),['2'])
    sqlite.exec("UPDATE cdr SET sipcallerip=3221225985 WHERE ID='1'")
    directories.set(ip,trunk)
    const timePeriod = '907d2335-b56b-4ced-bcc7-6131ac1bfbc3'
    const shift:DirectoryGroup = {id:timePeriod,name:'Day',kind:'period',entries:[],period:{zone:'Europe/Moscow',clock:['13:00','14:00']}}
    directories.set(timePeriod,shift)
    assert.deepEqual(byGroups({timePeriod}),['1','2'])
    assert.deepEqual(byGroups({timePeriod,callerGroup:phone}),['1'])
    assert.deepEqual(byGroups({timePeriod},[{...fixed},{...relative}],'2'),['2'])
    shift.period!.clock=['12:00','13:00']
    assert.deepEqual(byGroups({timePeriod}),[])
    assert.deepEqual(byGroups({},[{...fixed,timePeriod},relative]),['1'])
    assert.deepEqual(byGroups({timePeriod},[{...fixed},{...relative}]),[])
    const ua = '10aaf503-7152-464c-854a-b410f5f2e20b'
    const agents:DirectoryGroup = {id:ua,kind:'ua',name:'Devices',entries:['Phone_1']}
    directories.set(ua,agents)
    assert.deepEqual(byGroups({uaAGroup:ua}),['1'])
    assert.deepEqual(byGroups({uaBGroup:ua}),['2'])
    assert.deepEqual(byGroups({uaAGroup:ua,uaBGroup:ua}),[])
    assert.deepEqual(byGroups({uaAGroup:ua,callerGroup:phone}),['1'])
    const agentChoices=[{...fixed,uaAGroup:ua},{...fixed,uaBGroup:ua}]
    assert.deepEqual(byGroups({},agentChoices),['1','2'])
    assert.deepEqual(byGroups({},agentChoices,'2'),['2'])
    agents.entries=['PHONE','_1']
    assert.deepEqual(byGroups({uaAGroup:ua}),[])
    agents.entries=['%ne_1','phone_1','PHONE_%']
    assert.deepEqual(byGroups({uaAGroup:ua}),['1'])
    agents.entries=['phone%']
    assert.deepEqual(byGroups({uaAGroup:ua,uaBGroup:ua}),['1','2'])
    sqlite.exec("UPDATE cdr_ua SET ua='UA=1, demo/32' WHERE id=1; UPDATE cdr_ua SET ua=NULL WHERE id=2")
    agents.entries=['UA=1, %/32',"' OR 1=1 --"]
    assert.deepEqual(byGroups({uaAGroup:ua}),['1'])
    assert.deepEqual(byGroups({uaBGroup:ua}),['2'])
    sqlite.exec("UPDATE cdr_ua SET ua='phone_1' WHERE id=1; UPDATE cdr_ua SET ua='phoneX1' WHERE id=2")
    assert.deepEqual(byGroups({sourceGroup:ip,callerGroup:phone}),['1'])
    assert.deepEqual(byGroups({destinationGroup:ip,calledGroup:phone}),['2'])
    assert.deepEqual(byGroups({destinationGroup:ip,callerGroup:phone}),[])
    const choices = [{ ...fixed,callerGroup:phone },{ ...fixed,calledGroup:phone }]
    assert.deepEqual(byGroups({},choices),['1','2'])
    assert.deepEqual(byGroups({},choices,'2'),['2'])
    assert.deepEqual(byGroups({callerDomainGroup:domain}),['1'])
    assert.deepEqual(byGroups({calledDomainGroup:domain}),['2'])
    assert.deepEqual(byGroups({callerDomainGroup:domain,calledDomainGroup:domain}),[])
    assert.deepEqual(byGroups({callerDomainGroup:domain,destinationGroup:ip}),[])
    const domainChoices = [{ ...fixed,callerDomainGroup:domain },{ ...fixed,calledDomainGroup:domain }]
    assert.deepEqual(byGroups({},domainChoices),['1','2'])
    assert.deepEqual(byGroups({},domainChoices,'2'),['2'])
    sqlite.exec("UPDATE cdr SET caller_domain='A.TEST.', called_domain='pbx.a.test' WHERE ID='1'")
    sqlite.exec("UPDATE cdr SET caller_domain='192.0.2.1', called_domain=NULL WHERE ID='2'")
    assert.deepEqual(byGroups({callerDomainGroup:domain}),['1','2'])
    assert.deepEqual(byGroups({calledDomainGroup:domain}),[])
    directories.get(domain)!.entries = ['test','192.0.2.10']
    assert.deepEqual(byGroups({callerDomainGroup:domain}),[])
    directories.get(phone)!.entries = ['00%']
    assert.deepEqual(byGroups({callerGroup:phone}),['1','2'])
    assert.deepEqual(union([relative,fixed]),['1','2'])
    assert.deepEqual(union([fixed,fixed]),['1','2'])
    assert.deepEqual(union([relative,{...fixed,sip:'4'}],{caller:'002'}),['2'])
    assert.deepEqual(union([relative,{...fixed,sip:'4'}],{},'2026-12-19T10:00:00Z'),['2'])
    assert.deepEqual(union([{...relative,caller:'002'},{...fixed,to:'2026-12-17T10:00:00Z',from:'2026-12-17T09:00:00Z'}]),[])
    // A standard cdr_next has no fixed Call-ID header. The raw basename
    // retains case and slashes even though spool filenames are escaped.
    sqlite.exec(`ALTER TABLE cdr_next DROP COLUMN "custom_header__Call-ID";
      UPDATE cdr_next SET fbasename='Ab/C@domain' WHERE cdr_ID='1';`)
    idField='n.fbasename'
    headers.set('call-id','fbasename')
    assert.deepEqual(await ids({callId:'Ab/C@domain'}),['1'])
    assert.deepEqual(await ids({callId:'ab/C@domain'}),[])
    assert.deepEqual(await ids({callId:'Ab_C@domain'}),[])
    assert.deepEqual(await ids({callIdRule:'Ab/C%'}),['1'])
    assert.deepEqual(await ids({headerRule:'Call-ID:Ab/C%'}),['1'])
  } finally { await db.destroy() }
})
