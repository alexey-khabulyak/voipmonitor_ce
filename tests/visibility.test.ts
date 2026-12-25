import test from 'node:test'
import assert from 'node:assert/strict'
import { createNativeReport, nativeReportPage, renameNativeReport } from '../server/utils/native-reports.ts'
import { DatabaseSync } from 'node:sqlite'
import { Kysely, SqliteDialect, sql } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import { visibilitySchema, type Visibility } from '../shared/visibility.ts'
import { endpointVisibility, visibilityCondition } from '../server/utils/visibility.ts'
import { availableRights } from '../shared/access.ts'
import { filteredCalls, selectedCdrRows } from '../server/utils/cdr-query.ts'
import { callFilters } from '../server/utils/filters.ts'
import { subscriberHistory, subscriberStats } from '../server/utils/call-history.ts'

const rule: Visibility = { sensors: '1', ips: '192.0.2.0/24', numbers: '1001, +7495%', proxy: false, combine: 'all' }

test('native number patterns match literal fragments without overlaps or case folding',()=>{
  const can=(pattern:string,value:string)=>endpointVisibility([{...rule,ips:'',numbers:pattern}]).match(1,'','',[value])
  assert.ok(can('Sales%9%2','Sales-972'))
  assert.ok(can('%101','test101'))
  assert.ok(can('2%2','22'))
  assert.ok(!can('2%2','2'))
  assert.ok(!can('Sales%','sales92'))
  assert.ok(!can('X%a%a','Xa'))
})

test('visibility rejects malformed lists, wildcard injection, invalid IP ranges and unknown policy fields', () => {
  for (const change of [{ sensors:'1,,2' },{ sensors:'0' },{ sensors:'4294967296' },{ ips:'1.2.3.4/33' },
    { ips:'256.1.1.1' },{ numbers:'%' },{ numbers:'10%1' },{ numbers:'100_' },{ numbers:'1, '.repeat(20)+'2' },
    { domains:'*.example.org' },{ domains:'test%.example.org' },{ domains:'pbx.test:5060' },
    { domains:'bad..domain' },{ domains:'a.example.org,' },{ domains:'256.1.1.1' },{ proxy:'false' },{ combine:'either' },{ unknown:1 }]) {
    const data = { name:'team', grants:['calls'], visibility:{ ...rule, ...change } }
    assert.equal(visibilitySchema.safeParse(data.visibility).success,false)
  }
  assert.deepEqual(visibilitySchema.parse(rule),rule)
})

test('domain-only restrictions are inherited and cannot be bypassed via an unfiltered stream', () => {
  const visibility = visibilitySchema.parse({ ...rule, numbers:'', ips:'', sensors:'', domains:'PBX.example.org, 192.0.2.1' })
  assert.ok(!availableRights(visibility).includes('sniffer'))
  const { match } = endpointVisibility([visibility])
  const visible = (domain?:string) => match(null,'','',[],[],domain ? [domain] : [])
  assert.equal(visible('pbx.EXAMPLE.org'),true)
  assert.equal(visible('192.0.2.1'),true)
  assert.equal(visible('x.pbx.example.org'),false)
  assert.equal(visible(),false)
})

function readFixture(t:import('node:test').TestContext, reportEdits=false) {
  const sqlite = new DatabaseSync(':memory:')
  const dialect = new SqliteDialect({ database: {
    close: () => sqlite.close(),
    prepare(query) {
      const statement = sqlite.prepare(query)
      return {
        reader: !reportEdits || !/^(update daily_reports as r set descr=|insert into daily_reports )/.test(query),
        all: values => statement.all(...values as string[]),
        iterate: values => statement.iterate(...values as string[]),
        run: values => {
          if (!reportEdits) throw new Error('Expected only SELECT statements')
          return statement.run(...values as string[])
        },
      }
    },
  } })
  const db = new Kysely<Schema>({ dialect })
  t.after(() => db.destroy())
  return { db, sqlite }
}

test('native CDR and MESSAGE filters use separate mappings and match both ID and timestamp',async t=>{
  const {db,sqlite}=readFixture(t)
  sqlite.exec(`CREATE TABLE cdr(ID INTEGER,calldate TEXT,id_sensor INTEGER);
    INSERT INTO cdr VALUES(1,'a',1),(2,'a',1),(3,'a',1),(4,'a',2);
    CREATE TABLE cdr_next_1(cdr_ID INTEGER,calldate TEXT,custom_header_1 TEXT,custom_header_2 TEXT);
    INSERT INTO cdr_next_1 VALUES(1,'a','red1','A'),(2,'a','red','B'),(3,'a','blue','B'),
      (2,'b','red','A'),(4,'a','blue','B');
    CREATE TABLE message(ID INTEGER,calldate TEXT,id_sensor INTEGER,custom_header__XFixed TEXT);
    INSERT INTO message VALUES(1,'a',1,'blue'),(2,'a',1,'red'),(3,'a',1,NULL);`)
  const key='custom_header_1_1'
  const scope:Visibility={...rule,ips:'',numbers:'',
    cdrHeaders:[{key,level:0,pattern:'red%'},{key:'custom_header_1_2',level:1,pattern:'A'},{key,level:0,pattern:'blue'}],
    messageHeaders:[{key:'custom_header__XFixed',level:0,pattern:'red'}]}
  const rows=await db.selectFrom('cdr as c').select('ID').where(visibilityCondition([scope],'c')).orderBy('ID').execute()
  assert.deepEqual(rows.map(r=>Number(r.ID)),[1,3])
  const msg=await sql<{ID:number}>`select ID from message where ${visibilityCondition([scope],'message')}`.execute(db)
  assert.deepEqual(msg.rows.map(r=>r.ID),[2])
})

test('native CDR VLAN combines with parties inside the sensor and connected-only conditions',async t=>{
  const {db,sqlite}=readFixture(t)
  sqlite.exec(`CREATE TABLE cdr(ID INTEGER,id_sensor INTEGER,vlan INTEGER,caller TEXT,called TEXT,connect_duration INTEGER);
    INSERT INTO cdr VALUES(1,1,NULL,'100','200',1),(2,1,0,'100','200',1),(3,1,12,'100','200',NULL),
      (4,1,34,'400','200',0),(5,2,12,'400','200',1),(6,1,-1,'100','200',1);`)
  const base:Visibility={...rule,ips:'',numbers:'',vlans:[12]}
  const ids=async (patch:Partial<Visibility>)=>(await db.selectFrom('cdr as c').select('ID')
    .where(visibilityCondition([{...base,...patch}],'c')).orderBy('ID').execute()).map(row=>Number(row.ID))
  assert.deepEqual(await ids({vlans:[0,-1]}),[2,6])
  assert.deepEqual(await ids({numbers:'400'}),[])
  assert.deepEqual(await ids({numbers:'400',combine:'any'}),[3,4])
  assert.deepEqual(await ids({numbers:'400',combine:'any',connectedOnly:true}),[4])
  assert.equal(visibilitySchema.safeParse(base).success,false)
})

test('native report lists share current owner and primary group access, including for previously sent reports', async t => {
  const { db, sqlite } = readFixture(t)
  sqlite.exec(`
    CREATE TABLE users(id INTEGER, id_group INTEGER);
    INSERT INTO users VALUES (7,2);
    CREATE TABLE daily_reports(id INTEGER, descr TEXT, owner_uid INTEGER, private INTEGER,
      report_type INTEGER, disable INTEGER, timezone TEXT, last_run_at TEXT, report_last_days INTEGER);
    INSERT INTO daily_reports(id,descr,owner_uid,private) VALUES
      (1,'A',7,1),(2,'B',9,0),(3,'C',9,1),(4,'D',9,1),(5,'E',9,1),(6,'F',9,NULL),(7,'G',9,2);
    CREATE TABLE daily_reports_users_groups(daily_reports_id INTEGER,type TEXT,user_id INTEGER,group_id INTEGER);
    INSERT INTO daily_reports_users_groups VALUES
      (3,'group_r',NULL,2),(3,'group_w',NULL,2),(4,'user_w',7,NULL),(5,'group_w',NULL,3);
    CREATE TABLE daily_reports_sended(id INTEGER,daily_reports_id INTEGER, day TEXT,send_time TEXT,subject TEXT,send_email TEXT);
    INSERT INTO daily_reports_sended(id,daily_reports_id) SELECT id+10,id FROM daily_reports;
    INSERT INTO daily_reports_sended(id,daily_reports_id) VALUES(18,8);
  `)
  const actor = {provider:'voipmonitor' as const, id:'gui:7', name:'reader', grants:[], pending:false, nativeActions:{
    sentReports:true as const, reportDefinitions:true as const, auditMode:0 as const, fax:false,
    uploadPcap:false, journals:'none' as const, messageFile:false,
  }}
  const ids = async (view:'sent'|'definitions') => (await nativeReportPage(db,actor,{view,page:1})).rows.map(r=>r.id)
  assert.deepEqual(await ids('definitions'),[1,2,3,4,6])
  assert.deepEqual(await ids('sent'),[16,14,13,12,11])
  sqlite.exec("UPDATE users SET id_group=3; DELETE FROM daily_reports_users_groups WHERE user_id=7;")
  assert.deepEqual(await ids('definitions'),[1,2,5,6])
  assert.deepEqual(await ids('sent'),[16,15,12,11])
  await assert.rejects(nativeReportPage(db,{...actor,nativeActions:undefined},{view:'sent',page:1}),{statusCode:403})
})

test('only direct report administrators can see and rename unshared private reports, with independent history rights',async t=>{
  const {db,sqlite}=readFixture(t,true)
  sqlite.exec(`
    CREATE TABLE users(id INTEGER, id_group INTEGER, is_admin INTEGER);
    CREATE TABLE groups(id INTEGER,is_admin INTEGER);
    INSERT INTO users VALUES (7,NULL,1);
    CREATE TABLE daily_reports(id INTEGER, descr TEXT, owner_uid INTEGER, private INTEGER,
      report_type INTEGER, disable INTEGER, timezone TEXT, last_run_at TEXT, report_last_days INTEGER);
    INSERT INTO daily_reports(id,descr,owner_uid,private,disable) VALUES (1,'Private',8,1,1),(2,'Invalid',8,2,1);
    CREATE TABLE daily_reports_users_groups(daily_reports_id INTEGER,type TEXT,user_id INTEGER,group_id INTEGER);
    CREATE TABLE daily_reports_sended(id INTEGER,daily_reports_id INTEGER,day TEXT,send_time TEXT,subject TEXT,send_email TEXT);
    INSERT INTO daily_reports_sended(id,daily_reports_id) VALUES (3,1);
  `)
  const actor = {provider:'voipmonitor' as const,id:'gui:7',name:'director',grants:['users' as const,'groups' as const],pending:false,nativeActions:{
    reportDefinitions:true as const,reportRename:true as const,auditMode:0 as const,fax:false,
    uploadPcap:false,journals:'none' as const,messageFile:false,
  }}
  const page={view:'definitions' as const,page:1}
  const sent={view:'sent' as const,page:1}
  const change={id:1,previous:'Private',name:'Changed'}
  assert.deepEqual((await nativeReportPage(db,actor,page)).rows.map(r=>[r.id,r.editable]),[[1,true]])
  await assert.rejects(nativeReportPage(db,actor,sent),{statusCode:403})
  const history={...actor,nativeActions:{...actor.nativeActions,sentReports:true as const,reportDefinitions:undefined}}
  assert.deepEqual((await nativeReportPage(db,history,sent)).rows.map(r=>r.id),[3])
  await assert.rejects(renameNativeReport(db,history,change),{statusCode:403})
  assert.deepEqual((await nativeReportPage(db,{...actor,restricted:true},page)).rows,[])
  await renameNativeReport(db,actor,change)
  sqlite.exec('UPDATE users SET id_group=1')
  assert.deepEqual((await nativeReportPage(db,actor,page)).rows,[])
  sqlite.exec('INSERT INTO groups VALUES (1,1); UPDATE users SET is_admin=0')
  assert.deepEqual((await nativeReportPage(db,actor,page)).rows.map(r=>r.id),[1])
  sqlite.exec('UPDATE groups SET is_admin=0')
  assert.deepEqual((await nativeReportPage(db,actor,page)).rows,[])
  sqlite.exec('UPDATE users SET id_group=NULL,is_admin=0')
  assert.deepEqual((await nativeReportPage(db,history,sent)).rows,[])
  await assert.rejects(renameNativeReport(db,actor,{id:1,previous:'Changed',name:'Denied'}),{statusCode:409})
})

test('native RTP drafts lock owner and status and recheck current profile before insert',async t=>{
  const {db,sqlite}=readFixture(t,true)
  sqlite.exec(`
    CREATE TABLE users(id INTEGER, username TEXT, id_group INTEGER, blocked INTEGER, is_admin INTEGER, can_reports_edit INTEGER, create_only_private_reports INTEGER);
    INSERT INTO users VALUES (7,'viewer',2,NULL,0,1,0);
    CREATE TABLE groups(id INTEGER, can_reports_edit INTEGER, create_only_private_reports INTEGER, is_admin INTEGER);
    INSERT INTO groups VALUES (2,1,1,0);
    CREATE TABLE daily_reports(descr TEXT, report_type INTEGER, disable INTEGER, owner_uid INTEGER, owner_name TEXT,
      private INTEGER, use_user_restriction INTEGER, email TEXT, report_last_days INTEGER, at_or_every TEXT,
      at_hour INTEGER, at_min INTEGER, send_pdf INTEGER, send_if INTEGER);
  `)
  const policy={privateOnly:true,admin:false}
  const actor = {provider:'voipmonitor' as const,id:'gui:7',name:'other',grants:[],pending:false,nativeActions:{
    reportDefinitions:true as const,reportCreate:policy,auditMode:0 as const,fax:false,
    uploadPcap:false,journals:'none' as const,messageFile:false,
  }}
  const body={name:'RTP',email:'test@example.invalid',days:7,time:'04:59',private:true,useRestrictions:true}
  for (const patch of [{private:false},{useRestrictions:false}])
    await assert.rejects(createNativeReport(db,actor,{...body,...patch}),{statusCode:403})
  for (const patch of [{pending:true},{id:'7'},{nativeActions:undefined}])
    await assert.rejects(createNativeReport(db,{...actor,...patch},body),{statusCode:403})
  await createNativeReport(db,actor,body)
  assert.deepEqual(Object.values(sqlite.prepare('SELECT * FROM daily_reports').get()!),
    ['RTP',1,1,7,'viewer',1,1,body.email,7,'at',4,59,0,0])
  sqlite.exec('UPDATE groups SET can_reports_edit=0')
  await assert.rejects(createNativeReport(db,actor,body),{statusCode:409})
  sqlite.exec('UPDATE users SET id_group=NULL')
  await assert.rejects(createNativeReport(db,actor,body),{statusCode:409})
  policy.privateOnly=false
  policy.admin=true
  await assert.rejects(createNativeReport(db,actor,{...body,useRestrictions:false}),{statusCode:409})
  sqlite.exec('UPDATE users SET is_admin=1')
  await createNativeReport(db,actor,{...body,useRestrictions:false,private:false})
  assert.equal(sqlite.prepare('SELECT count(*) n FROM daily_reports').get()?.n,2)
})

test('only the current owner, public or write shares allow native report edits and stale writes fail',async t=>{
  const {db,sqlite}=readFixture(t,true)
  sqlite.exec(`
    CREATE TABLE users(id INTEGER, id_group INTEGER);
    INSERT INTO users VALUES (7,2);
    CREATE TABLE daily_reports(id INTEGER, descr TEXT, owner_uid INTEGER, private INTEGER,
      report_type INTEGER, disable INTEGER, timezone TEXT, last_run_at TEXT, report_last_days INTEGER);
    INSERT INTO daily_reports(id,descr,owner_uid,private,disable) VALUES
      (1,'A',7,1,1),(2,'B',9,0,1),(3,'C',9,1,1),(4,'D',9,1,1),(5,'E',9,1,1),(6,NULL,9,NULL,1),(7,'G',9,2,1);
    CREATE TABLE daily_reports_users_groups(daily_reports_id INTEGER,type TEXT,user_id INTEGER,group_id INTEGER);
    INSERT INTO daily_reports_users_groups VALUES
      (3,'group_r',NULL,2),(3,'user_r',7,NULL),(4,'user_w',7,NULL),(5,'group_w',NULL,2);
  `)
  const actor = {provider:'voipmonitor' as const, id:'gui:7', name:'editor', grants:[], pending:false, nativeActions:{
    reportDefinitions:true as const, reportRename:true as const, auditMode:0 as const, fax:false,
    uploadPcap:false, journals:'none' as const, messageFile:false,
  }}
  const {rows}=await nativeReportPage(db,actor,{view:'definitions',page:1})
  assert.ok(rows.every(row=>row.deletable===undefined))
  assert.deepEqual(rows.filter(r=>r.editable).map(r=>r.id).sort(),[1,2,4,5,6])
  const write=(id:number,previous:string|null)=>renameNativeReport(db,actor,{id,previous,name:'Изменено'})
  await assert.rejects(renameNativeReport(db,{...actor,nativeActions:undefined},{id:1,previous:'A',name:'X'}),{statusCode:403})
  for (const [id,previous] of [[1,'a'],[1,'A '],[3,'C'],[7,'G'],[6,'']] as const)
    await assert.rejects(write(id,previous),{statusCode:409})
  for (const row of rows.filter(r=>r.editable)) {
    await write(row.id,row.name)
    await assert.rejects(write(row.id,row.name),{statusCode:409})
  }
  sqlite.exec('UPDATE users SET id_group=3; DELETE FROM daily_reports_users_groups WHERE user_id=7;')
  for(const id of [4,5]) await assert.rejects(write(id,'Изменено'),{statusCode:409})
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM daily_reports WHERE disable=1 AND descr='Изменено'").get()?.n,5)
})

test('SQL restrictions intersect group, user and template alternatives before totals and history', async t => {
  const { db, sqlite } = readFixture(t)
  sqlite.exec(`
    CREATE TABLE cdr(ID TEXT,calldate TEXT,id_sensor INTEGER,sipcallerip INTEGER,sipcalledip INTEGER,
      caller TEXT,called TEXT,connect_duration,duration,lastSIPresponseNum,a_ua_id,b_ua_id,lastSIPresponse_id);
    INSERT INTO cdr VALUES
      ('1','2026-12-17 00:01:00',1,3221225984,1,'1001','2001',10,10,200,NULL,NULL,NULL),
      ('2','2026-12-17 00:02:00',1,1,3221226239,'3001','+749500',NULL,1,407,NULL,NULL,NULL),
      ('3','2026-12-17 00:03:00',2,1,3221225984,'1001','2002',20,21,200,NULL,NULL,NULL),
      ('4','2026-12-17 00:04:00',1,3221226240,1,'2003','1001',30,32,200,NULL,NULL,NULL),
      ('5','2026-12-17 00:05:00',1,1,3221225984,'10010','2004',50,51,200,NULL,NULL,NULL),
      ('6','2026-12-17 00:06:00',1,4294967295,1,'2005','1001',60,61,200,NULL,NULL,NULL);
    ALTER TABLE cdr ADD caller_domain TEXT;
    ALTER TABLE cdr ADD called_domain TEXT;
    UPDATE cdr SET caller_domain='one.example.org' WHERE ID IN ('1','3');
    UPDATE cdr SET called_domain='ONE.example.org' WHERE ID='4';
    UPDATE cdr SET caller_domain='sub.one.example.org' WHERE ID='2';
    UPDATE cdr SET called_domain='two.example.org' WHERE ID='1';
    CREATE TABLE cdr_ua(id INTEGER);
    CREATE TABLE cdr_sip_response(id INTEGER);
    CREATE TABLE cdr_next(cdr_ID TEXT,calldate TEXT);
    CREATE TABLE cdr_proxy(cdr_ID TEXT,calldate TEXT,dst INTEGER);
    INSERT INTO cdr_proxy VALUES ('4','2026-12-17 00:04:00',3221225985),('6','2026-12-17 00:04:00',3221225985);
  `)
  const asOf = '2026-12-17T01:00:00Z'
  sqlite.exec(`
    ALTER TABLE cdr ADD a_received INTEGER;
    ALTER TABLE cdr ADD b_received INTEGER;
    UPDATE cdr SET a_received = 1 WHERE ID = '2';
    UPDATE cdr SET b_received = 1 WHERE ID = '1';
    UPDATE cdr SET a_received = 100, b_received = 100 WHERE ID = '3';
    UPDATE cdr SET a_received = 0, b_received = 0 WHERE ID = '4';
  `)
  const reportIds = async (filters: object, scopes: Visibility[] = []) => {
    const query = filteredCalls(db, callFilters.parse(filters), Date.parse(asOf), undefined, scopes)
    return (await query.select('cdr.ID').orderBy('cdr.ID').execute()).map(row => row.ID)
  }
  const both = { onlyConnected: '1', onlyCdrWithRtp: '1' }
  assert.deepEqual(await reportIds({ onlyConnected: '1' }), ['1','3','4','5','6'])
  assert.deepEqual(await reportIds({ onlyCdrWithRtp: '1' }), ['1','2','3'])
  assert.deepEqual(await reportIds(both), ['1','3'])
  assert.deepEqual(await reportIds(both, [rule]), ['1'])
  assert.deepEqual(await reportIds({ onlyCdrWithRtp: '1' }, [{ ...rule, connectedOnly: true }]), ['1'])
  const ids = async (...scopes: Visibility[]) => {
    const query = filteredCalls(db,callFilters.parse({}),Date.parse(asOf), [
      { hours:24,sip:'2',number:'' },{ hours:24,sip:'4',number:'' },
    ],scopes)
    return (await query.select('cdr.ID').orderBy('cdr.ID').execute()).map(row=>row.ID)
  }
  assert.deepEqual(await ids(),['1','2','3','4','5','6'])
  assert.deepEqual(await ids(rule),['1','2'])
  const connected = {...rule,combine:'any',connectedOnly:true} as const
  assert.deepEqual(await ids(connected),['1','4','5','6'])
  const keys=['1','2','3','4'].map(ID=>({ID,calldate:'2026-12-17 00:0'+ID+':00'}))
  const selected=async()=> (await selectedCdrRows(db,keys,[connected]).select('cdr.ID').orderBy('cdr.ID').execute()).map(r=>r.ID)
  assert.deepEqual(await selected(),['1','4'])
  keys[0]!.calldate=keys[1]!.calldate
  assert.deepEqual(await selected(),['4'])
  sqlite.exec("UPDATE cdr SET connect_duration=0 WHERE ID='2'")
  assert.deepEqual(await ids(connected),['1','2','4','5','6'])
  assert.deepEqual(await reportIds(both, [rule]), ['1','2'])
  sqlite.exec("UPDATE cdr SET connect_duration=NULL WHERE ID='2'")
  for(const table of ['c','cdr','message','sip_msg','r'] as const) {
    const condition=visibilityCondition([connected],table).compile(db)
    assert.equal(/connect_duration. is not null/i.test(condition.sql),table==='c'||table==='cdr')
  }
  assert.deepEqual(await ids({...rule,combine:'any'}),['1','2','4','5','6'])
  assert.deepEqual(await ids({...rule,proxy:true}),['1','2','4'])
  assert.deepEqual(await ids({...rule,ips:'255.255.255.255/32'}),['6'])
  assert.deepEqual(await ids(rule,{...rule,ips:'',numbers:'2001'}),['1'])
  assert.deepEqual(await ids(rule,{...rule,sensors:'2'}),[])
  const domainRule = { ...rule, ips:'', numbers:'', domains:'One.example.org' }
  assert.deepEqual(await ids(domainRule),['1','4'])
  assert.deepEqual(await ids(domainRule,{ ...domainRule,domains:'two.example.org' }),['1'])
  assert.deepEqual(await ids({ ...rule,domains:'one.example.org' }),['1'])
  assert.deepEqual(await ids({ ...domainRule,numbers:'3001',combine:'any' }),['1','2','4'])
  for (const [table,fields] of [['c','caller_domain,called_domain'],['message','caller_domain,called_domain'],
    ['sip_msg','domain_src,domain_dst'],['r','to_domain']] as const) {
    const condition = visibilityCondition([domainRule],table).compile(db)
    const columns = fields.split(',').map(name => "'one.example.org' as " + name)
    const result = sqlite.prepare('SELECT 1 FROM (SELECT 1 AS id_sensor,' + columns.join(',') + ') AS ' + table +
      ' WHERE ' + condition.sql)
    assert.ok(result.get(...condition.parameters as (string|number)[]))
  }
  const leg = { ID:'1', calldate:'2026-12-17 00:01:00', caller:'1001',called:'2001' }
  const opts = { side:'a',days:'1',period:'recent',asOf } as const
  const history = await subscriberHistory(db,leg,{...opts,page:1},[rule])
  assert.deepEqual(history.rows.map(r=>r.ID),['1'])
  const stats = await subscriberStats(db,leg,{...opts,zone:'UTC'},[rule])
  assert.equal(stats.total.calls,1)
  assert.equal(stats.total.acd,10)
  sqlite.exec("UPDATE cdr SET id_sensor=NULL WHERE ID='1'")
  assert.deepEqual(await ids(rule),['2'])
  assert.deepEqual(await ids({...rule,sensors:''}),['1','2','3'])
  const bySensor = filteredCalls(db,callFilters.parse({sensorId:'1'}),Date.parse(asOf))
  assert.deepEqual((await bySensor.select('cdr.ID').orderBy('cdr.ID').execute()).map(row=>row.ID),['2','4','5','6'])
  assert.deepEqual((await subscriberHistory(db,leg,{...opts,page:1},[rule])).rows,[])
})
