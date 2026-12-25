import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Kysely, SqliteDialect } from 'kysely'
import { availableRights } from '../shared/access.ts'
import { hasRestrictions, strictestMask, visibilitySchema, type Visibility, type NumberMask } from '../shared/visibility.ts'
import { directionRequested, maskedFiltersAllowed } from '../shared/cdrMask.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { callSource } from '../server/utils/cdr-query.ts'
import type { H3Event } from 'h3'
import { dashboardRange } from '../shared/dashboard.ts'
import { callRows, checkCdrMask } from '../server/utils/journal.ts'
import { csvEncoder } from '../server/utils/cdr-csv.ts'
import type { Schema } from '../server/utils/db.ts'

const rule: Visibility = { sensors:'', ips:'', numbers:'', proxy:false, combine:'all' }
const personal: Visibility = { ...rule, numberMask:'last2' }
const team: Visibility = { ...rule, numberMask:'last4' }

test('number masks apply independently of row restrictions and cannot be relaxed by overrides', () => {
  assert.equal(hasRestrictions(rule),false)
  assert.equal(hasRestrictions(personal),true)
  assert.equal(strictestMask(rule),undefined)
  assert.equal(strictestMask(personal,team),'last2')
  assert.equal(strictestMask(team,personal),'last2')
  assert.equal(strictestMask({ ...rule, numberMask:'hidden' },personal),'hidden')
  assert.equal(visibilitySchema.safeParse({ ...rule, numberMask:'last10' }).success,false)
  assert.deepEqual(availableRights(team,personal),['calls','details','export','registrations','live','sniffer','messages','tickets','alerts','audit','summary','charts','dashboard','network','reports'])
  for (const action of ['notes','sip','dtmf','dtmf-digits','pcap','audio']) {
    assert.equal(apiRights('/api/calls/1/'+action,'GET',{},true,true),null)
    assert.equal(apiRights('/api/calls/1/'+action,'GET',{ download:'1' },true,true),null)
  }
  for (const action of ['record','overview','extra','rtp','rtcp','rtcp-summary','quality','map','legs','history','history-stats'])
    assert.deepEqual(apiRights('/api/calls/1/'+action,'GET',{},true,true),['calls','details'])
  for (const masked of [true,false])
    assert.deepEqual(apiRights('/api/calls/1/record','GET',{ report:'1' },true,masked),['calls','details','export'])
})

test('filters and template groups cannot probe masked values or sort by hidden data', () => {
  const valid = { number:'', sip:'all', sipCode:200, cdrId:'1', rtpB:'present', sort:'calldate', codeRule:'!401' }
  assert.ok(maskedFiltersAllowed(valid,[{ sourceIp:'192.0.2.1', hours:1 }]))
  for (const key of ['number','caller','called','callerDomain','calledDomain','callerName','callId','uaA','uaB',
    'sipText','responseRule','customRule','headerRule','callerRule','calledRule','domainARule','domainBRule','callIdRule',
    'numberRule','nameRule','uaARule','uaBRule','dtmfSequence','unknown']) {
    const input = { [key]:'123' }
    assert.ok(!maskedFiltersAllowed(input),key)
    assert.ok(!maskedFiltersAllowed(valid,[valid,input]),key)
  }
  for (const sort of ['caller','called','sipText','uaA','uaB']) assert.ok(!maskedFiltersAllowed({sort}))
})

test('masked analytics use technical filters only and cannot read the report archive or schedule', () => {
  const request = (numberMask?: NumberMask) => ({ context:{ identity:{ numberMask } } }) as H3Event
  const range = { from:'2026-12-17T09:00:00Z', to:'2026-12-17T10:00:00Z' }
  const filters = { ...range, sip:'all', number:'' }
  const probe = { ...filters, number:'123' }
  assert.doesNotThrow(() => checkCdrMask(request('last2'),filters))
  assert.doesNotThrow(() => checkCdrMask(request(),probe))
  for (const mask of ['last2','last4','hidden'] as const) {
    assert.throws(() => checkCdrMask(request(mask),probe),{ statusCode:403 })
  }
  assert.ok(dashboardRange.safeParse(range).success)
  assert.ok(!dashboardRange.safeParse({ ...range, number:'123' }).success)
  assert.deepEqual(apiRights('/api/reports','POST',{},true,true),null)
  for (const path of ['schedule','1-2'])
    assert.equal(apiRights('/api/reports/'+path,'GET',{},true,true),null)
})

test('journal projection removes duplicate identifiers from both sides, deep links and all CSV fields', async t => {
  const sqlite = new DatabaseSync(':memory:')
  const db = new Kysely<Schema>({ dialect:new SqliteDialect({database:sqlite}) })
  t.after(() => db.destroy())
  sqlite.function('char_length', s => String(s).length)
  sqlite.function('least',(a,b) => Math.min(Number(a),Number(b)))
  sqlite.function('regexp',(pattern,value) => Number(new RegExp(String(pattern)).test(String(value))))
  sqlite.function('inet_ntoa', ip => ip)
  sqlite.exec(`
    CREATE TABLE cdr(ID,calldate,id_sensor,caller,called,callername,caller_domain,called_domain,sipcallerport,
      sipcalledport,duration,connect_duration,lastSIPresponseNum,a_mos_min_mult10,b_mos_min_mult10,callend,
      progress_time,payload,whohanged,sipcallerip,sipcalledip,a_ua_id,b_ua_id,lastSIPresponse_id);
    CREATE TABLE cdr_next(cdr_ID,calldate,fbasename);
    CREATE TABLE cdr_ua(id,ua);
    CREATE TABLE cdr_sip_response(id,lastSIPresponse);
    INSERT INTO cdr_next VALUES ('1','2026-12-17 10:00:00','secret-123456789');
    INSERT INTO cdr_ua VALUES (1,'secret-123456789');
    INSERT INTO cdr_sip_response VALUES (1,'secret-123456789');
    INSERT INTO cdr(ID,calldate,caller,called,callername,caller_domain,called_domain,a_ua_id,b_ua_id,lastSIPresponse_id)
      VALUES ('1','2026-12-17 10:00:00','+123456789','1001','secret','secret','secret',1,1,1);`)
  function read(mask?:NumberMask, idField:'n.fbasename'|'n.custom_header__Call-ID'='n.fbasename') {
    const q = callRows(callSource(db),mask,undefined,idField).compile()
    return sqlite.prepare(q.sql).get(...q.parameters as (string|number)[]) as Parameters<ReturnType<typeof csvEncoder>['line']>[0]
  }
  assert.equal(read().caller,'+123456789')
  assert.equal(read().callId,'secret-123456789')
  for (const [mode,caller,called] of [['last4','****6789','****01'],['last2','****89','****01'],['hidden','****','****']] as const) {
    const row = read(mode)
    assert.equal(row.caller,caller)
    assert.equal(row.called,called)
    assert.doesNotMatch(JSON.stringify(row),/secret|123456789|1001/)
    for (const excel of [true,false]) {
      const line = csvEncoder('all','UTC',excel).line(row)
      assert.ok(line.includes(caller) && line.includes(called))
      assert.doesNotMatch(line,/secret|123456789|1001/)
    }
  }
  for (const value of ['123','+123','sip:123456','*1234#','a1001','12-34','1234+5678']) {
    sqlite.prepare('update cdr set caller=?').run(value)
    assert.equal(read('last4').caller,'****')
  }
  sqlite.exec("update cdr set caller=null, called=''")
  assert.equal(read('last4').caller,null)
  assert.equal(read('hidden').called,null)
  sqlite.exec(`ALTER TABLE cdr_next ADD COLUMN "custom_header__Call-ID" TEXT;
    UPDATE cdr_next SET "custom_header__Call-ID"='custom-secret';`)
  assert.equal(read(undefined,'n.custom_header__Call-ID').callId,'custom-secret')
  assert.equal(read('hidden','n.custom_header__Call-ID').callId,null)
})

test('a masked account cannot obtain call direction by requesting the column or the sort', () => {
  assert.equal(directionRequested(false, true, 'calldate'), true)
  assert.equal(directionRequested(false, false, 'direction'), true)
  assert.equal(directionRequested(false, false, 'calldate'), false)
  assert.equal(directionRequested(true, true, 'calldate'), false)
  assert.equal(directionRequested(true, false, 'direction'), false)
})
