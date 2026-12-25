import { installRegexp } from './sql-regexp.ts'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Kysely, SqliteDialect } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import { callExtra, configuredHeaders, resolveCallIdField } from '../server/utils/cdr-extra.ts'
import { headerCatalog, resolveHeaderColumns, webHeaderFields } from '../server/utils/cdr-headers.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { callFilters } from '../server/utils/filters.ts'
import { defaultQuery, viewFragment, parseJournalLink } from '../shared/cdrLinks.ts'
import { readTemplates, serializeTemplates } from '../shared/cdrTemplates.ts'

test('only explicit fixed X headers, never authentication, DTMF, duplicates or SQL fragments', () => {
  const valid = configuredHeaders('X-Test, x-test, Call-ID, X-Auth, Authorization, X-Pin, X-Dtmf-Symbol, X-API-Key, X-Secret, X-Token, X-Digest-Username, X-Voipmonitor-Custom1, X-a.b, X-a`, X-Trace-ID')
  assert.deepEqual(valid, ['X-Test', 'X-Trace-ID'])
  assert.equal(configuredHeaders(Array.from({ length: 20 }, (_, i) => 'X-Field-' + i).join(',')).length, 16)
})

test('dynamic header links and templates keep the original version and reject invalid identifiers', async () => {
  const filter = {headerRule:'X-Team#10:West:7,!East%'}
  assert.ok(callFilters.safeParse(filter).success)
  assert.equal(parseJournalLink(viewFragment({...defaultQuery,...filter},[]))?.query.headerRule,filter.headerRule)
  const saved = serializeTemplates([{name:'branch',values:{...filter,number:'',sip:'all',hours:24}}])
  assert.equal(readTemplates(saved).items[0]?.values.headerRule,filter.headerRule)
  for (const name of ['X-A#0','X-A#01','X-A#11','X-A#1#2','X-A#1\x60','X-Token#1','X-VoipMonitor-Custom1#1','Call-ID#1'])
    assert.ok(!callFilters.safeParse({headerRule:name+':%'}).success,name)
  const rights = apiRights('/api/directories/headers','GET',{})!
  const read = async()=>[{name:'X-Team#10',column:'custom_header_10',active:false}]
  assert.equal((await resolveHeaderColumns([{},filter],rights,read))?.get('x-team#10'),'custom_header_10')
  await assert.rejects(resolveHeaderColumns([{headerRule:'X-Team#1:%'}],rights,read),{statusCode:422})
  for (const right of rights)
    await assert.rejects(resolveHeaderColumns([{},filter],rights.filter(r=>r!==right),()=>assert.fail()),{statusCode:403})
})

test('external CDR fields use catalog names, visibility rules and the complete leg key', async()=>{
  const rights = apiRights('/api/directories/headers','GET',{})!
  const read = async(dynamic:boolean)=>{
    assert.equal(dynamic,true)
    return [{name:'X-Team',column:'custom_header__X-Team'},{name:'X-Team#2',column:'custom_header_2',active:false},{name:'X-Team#2.2',column:'custom_header_2',active:true}]
  }
  const names=['x-team','X-TEAM#2','X-Team#2.2']
  assert.deepEqual(await webHeaderFields(undefined,[],()=>assert.fail()),[])
  for(const right of rights)
    await assert.rejects(webHeaderFields(names,rights.filter(r=>r!==right),()=>assert.fail()),{statusCode:403})
  await assert.rejects(webHeaderFields([...names,'X-Unknown'],rights,read),{statusCode:422})
  const fields=await webHeaderFields(names,rights,read)
  const sqlite=new DatabaseSync(':memory:')
  sqlite.function('char_length',s=>String(s).length)
  installRegexp(sqlite)
  sqlite.exec(`
    CREATE TABLE cdr(ID INTEGER,calldate TEXT);
    INSERT INTO cdr VALUES (1,'today'),(2,'today'),(3,'today');
    CREATE TABLE cdr_next(cdr_ID INTEGER,calldate TEXT,"custom_header__X-Team" TEXT);
    INSERT INTO cdr_next VALUES (1,'today',' East '),(2,'today','token 345');
    CREATE TABLE cdr_next_2(cdr_ID INTEGER,calldate TEXT,custom_header_2 TEXT);
    INSERT INTO cdr_next_2 VALUES (1,'today','North'),(3,'yesterday','wrong');
    CREATE TABLE cdr_next_1(cdr_ID INTEGER,calldate TEXT,custom_header_2 TEXT);
    INSERT INTO cdr_next_1 VALUES (1,'yesterday','wrong'),(1,'today','West'),(2,'today','PIN 345');
  `)
  const db=new Kysely<Schema>({dialect:new SqliteDialect({database:async()=>assert.fail()})})
  try {
    const query=db.selectFrom('cdr as c').leftJoin('cdr_next as n',join=>join
      .onRef('c.ID','=','n.cdr_ID').onRef('c.calldate','=','n.calldate'))
      .select(fields).orderBy('c.ID').compile()
    const rows=sqlite.prepare(query.sql).all(...query.parameters as string[])
    assert.deepEqual(rows.map(row=>({...row})),[
      {'X-Team':'East','X-Team#2':'West','X-Team#2.2':'North'},{'X-Team':null,'X-Team#2':null,'X-Team#2.2':null},{'X-Team':null,'X-Team#2':null,'X-Team#2.2':null},
    ])
  } finally { sqlite.close() }
})

test('CDR extras are scoped to one leg and date, scale TTL and return only permitted header values', async () => {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.function('database', () => 'voipmonitor')
  sqlite.exec(`
    ATTACH DATABASE ':memory:' AS information_schema;
    CREATE TABLE information_schema.columns(table_schema TEXT, table_name TEXT, column_name TEXT COLLATE NOCASE);
    INSERT INTO information_schema.columns VALUES
      ('voipmonitor','cdr_next','custom_header__X-Team'),('voipmonitor','cdr_next','custom_header__X-Auth'),
      ('voipmonitor','cdr_next','custom_header__X-Private'),('other','cdr_next','custom_header__X-Missing');
    CREATE TABLE cdr(ID INTEGER, calldate TEXT, ttl_min INTEGER, ttl_avg_mult10 INTEGER, ttl_max INTEGER,
      vlan INTEGER, sighup INTEGER, max_retransmission_invite INTEGER,
      a_ttl_min INTEGER, a_ttl_avg_mult10 INTEGER, a_ttl_max INTEGER, a_reordered INTEGER,
      b_ttl_min INTEGER, b_ttl_avg_mult10 INTEGER, b_ttl_max INTEGER, b_reordered INTEGER);
    INSERT INTO cdr VALUES (1,'today', 47, 498, 54, 0, 0, 0, 48, 480, 48, 0, NULL, NULL, NULL, NULL);
    INSERT INTO cdr(ID,calldate) VALUES (2,'today');
    CREATE TABLE cdr_next(cdr_ID INTEGER,calldate TEXT,custom_header1 TEXT, digest_username TEXT, match_header TEXT,
      "custom_header__X-Team" TEXT, "custom_header__X-Auth" TEXT, "custom_header__X-Private" TEXT, dtmf TEXT);
    INSERT INTO cdr_next VALUES (1,'yesterday','wrong',null,null,'another',null,null,null),
      (1,'today','  phone 7  ','secret','secret','East','secret','secret','secret');
    CREATE TABLE cdr_proxy(cdr_ID INTEGER,calldate TEXT,dst INTEGER);
    INSERT INTO cdr_proxy VALUES (1,'today',3221225985),(1,'today',3221225985),(2,'today',2),(1,'yesterday',3);
  `)
  // Kysely uses better-sqlite3's array binding. node:sqlite expects positional arguments.
  const dialect = new SqliteDialect({ database: {
    close: () => sqlite.close(),
    prepare(query) {
      const statement = sqlite.prepare(query)
      return {
        reader: true,
        all: values => statement.all(...values as string[]),
        iterate: values => statement.iterate(...values as string[]),
        run: () => { throw new Error('Expected only SELECT statements') },
      }
    },
  } })
  const db = new Kysely<Schema>({ dialect })
  try {
    const catalog = () => headerCatalog(db,'X-Team, X-Auth, X-Missing')
    assert.deepEqual(await catalog(),[{name:'X-Team',column:'custom_header__X-Team'}])
    await assert.rejects(resolveCallIdField(db),/Missing CDR identifier/)
    sqlite.exec("INSERT INTO information_schema.columns VALUES ('voipmonitor','cdr_next','fbasename')")
    const stock=db.withPlugin({transformQuery:({node})=>node,transformResult:async({result})=>result})
    assert.equal(await resolveCallIdField(stock),'n.fbasename')
    assert.deepEqual((await catalog())[0],{name:'Call-ID',column:'fbasename'})
    sqlite.exec("INSERT INTO information_schema.columns VALUES ('voipmonitor','cdr_next','custom_header1'), ('voipmonitor','cdr_next','custom_header__Call-ID')")
    assert.equal(await resolveCallIdField(db),'n.custom_header__Call-ID')
    assert.equal(await resolveCallIdField(stock),'n.fbasename')
    assert.deepEqual((await catalog()).map(c=>c.name),['Call-ID','X-VoipMonitor-Custom1','X-Team'])
    const rights = apiRights('/api/directories/headers','GET',{})!
    assert.deepEqual(rights,['calls','details','directories'])
    const filter = { headerRule:'x-team:Branch:7,west%' }
    assert.equal((await resolveHeaderColumns([{},filter],rights,catalog))?.get('x-team'),'custom_header__X-Team')
    for (const name of ['X-Missing','X-Private','X-Auth'])
      await assert.rejects(resolveHeaderColumns([{headerRule:name+':%'}],rights,catalog),{ statusCode:422 })
    for (const right of rights)
      await assert.rejects(resolveHeaderColumns([{},filter],rights.filter(r=>r!==right),()=>assert.fail()),{ statusCode:403 })
    assert.equal(await resolveHeaderColumns([{}],[],()=>assert.fail()),undefined)
    for (const headerRule of ['Authorization:%','X-DTMF:%','X-API-Key:%','X-Auth:%','n.bad:%','X-Team:','X-Team:R(.*.*)','X-Team:bad\nvalue'])
      assert.ok(!callFilters.safeParse({headerRule}).success,headerRule)
    assert.equal(parseJournalLink(viewFragment({...defaultQuery,...filter},[]))?.query.headerRule,filter.headerRule)
    const saved = serializeTemplates([{name:'branch',values:{...filter,number:'',sip:'all',hours:24}}])
    assert.equal(readTemplates(saved).items[0]?.values.headerRule,filter.headerRule)
    const read = (config = '') => callExtra(db,'1','today',config)
    const masked = (mask: 'last2' | 'last4' | 'hidden') => callExtra(db,'1','today','X-Team',mask,'X-Team#1')
    assert.deepEqual(await read(), {
      ttl: { min: 47, average: 49.8, max: 54 }, vlan: 0, sighup: 0, inviteRetries: 0,
      a: { ttl: { min: 48, average: 48, max: 48 }, reordered: 0 }, b: { ttl: null, reordered: null },
      proxies: ['192.0.2.1'], headers: [{ name: 'X-VoipMonitor-Custom1', value: 'phone 7' }],
    })
    assert.deepEqual((await read('X-Team, X-Auth, X-Missing'))?.headers, [
      { name: 'X-VoipMonitor-Custom1', value: 'phone 7' }, { name: 'X-Team', value: 'East' },
    ])
    assert.equal(await callExtra(db,'1','yesterday',''),null)
    const empty = await callExtra(db,'2','today','')
    assert.deepEqual(empty?.headers, [])
    assert.equal(empty?.ttl, null)
    const technical = { ...await read(), headers: [] }
    for (const mask of ['last2','last4','hidden'] as const) assert.deepEqual(await masked(mask), technical)
    assert.deepEqual(await callExtra(db,'2','today','X-Team','hidden'),empty)
    assert.equal(await callExtra(db,'1','yesterday','X-Team','last2'),null)
    for (const value of ['   ', 'Digest username="user"', 'Basic abc', 'a\r\nAuthorization: abc', 'PIN: 1234',
      'DTMF: 123', 'PIN 1234', 'SIP Bearer abc', '\tEast', '<script>', 'x'.repeat(256), 'x'.repeat(255)]) {
      sqlite.prepare('update cdr_next set custom_header1 = ?').run(value)
      assert.deepEqual((await read())?.headers.map(h => h.value), value.length === 255 ? [value] : [])
    }
    // Even a configured header cannot cause a lookup or a join for a masked user.
    sqlite.exec('DROP TABLE cdr_next; DETACH DATABASE information_schema')
    assert.deepEqual(await masked('hidden'),technical)
  } finally { await db.destroy() }
})
