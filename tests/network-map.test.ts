import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Kysely, SqliteDialect } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import { filteredCalls } from '../server/utils/cdr-query.ts'
import { callFilters } from '../server/utils/filters.ts'
import { networkMapData, networkRtp, networkSip } from '../server/utils/network-map.ts'
import { mapJournalLink, networkFilters, networkPage } from '../shared/networkMap.ts'
import { parseJournalLink } from '../shared/cdrLinks.ts'
import { ipNumber } from '../server/utils/rtp-query.ts'

const filters = networkFilters.parse({ from: '2026-12-17T00:00:00Z', to: '2026-12-18T00:00:00Z', number: '42', sip: '2' })

test('network groups SIP without RTP fan-out and links back to the same calls in both grouping modes', async () => {
  const sqlite = new DatabaseSync(':memory:')
  const db = new Kysely<Schema>({ dialect: new SqliteDialect({ database: sqlite }) })
  const a = ipNumber('192.168.1.1'), b = ipNumber('10.0.0.2')
  sqlite.exec(`
    CREATE TABLE cdr(ID TEXT,calldate TEXT,caller TEXT,called TEXT,connect_duration,lastSIPresponseNum,
      sipcallerip,sipcalledip,sipcallerport,sipcalledport,a_ua_id,b_ua_id,lastSIPresponse_id);
    INSERT INTO cdr VALUES
      ('1','2026-12-17 00:00:00','42',NULL,0,200,${a},${b},5060,5060,NULL,NULL,NULL),
      ('2','2026-12-17 01:00:00',NULL,'142',25,200,${a},${b},5061,5060,NULL,NULL,NULL),
      ('3','2026-12-17 01:00:00','42',NULL,11,200,${b},${a},5060,5060,NULL,NULL,NULL),
      ('4','2026-12-18 00:00:00','42',NULL,5,200,${b},${a},5060,5060,NULL,NULL,NULL),
      ('5','2026-12-17 01:00:00','42',NULL,NULL,486,${b},${a},5060,5060,NULL,NULL,NULL),
      ('6','2026-12-17 01:00:00','4',NULL,9,200,${b},${a},5060,5060,NULL,NULL,NULL);
    CREATE TABLE cdr_ua(id INTEGER);
    CREATE TABLE cdr_sip_response(id INTEGER);
    CREATE TABLE cdr_next(cdr_ID TEXT,calldate TEXT);
    CREATE TABLE cdr_rtp(cdr_ID TEXT,calldate TEXT,flags,received,loss,saddr,daddr,sport,dport);
    INSERT INTO cdr_rtp VALUES
      ('1','2026-12-17 00:00:00',22,100,1,${a},${b},1000,2000),
      ('1','2026-12-17 00:00:00',4,90,0,${a},${b},1001,2000),
      ('1','2026-12-17 00:00:00',10,4,0,${b},${a},2000,1000),
      ('1','2026-12-17 00:00:00',4,0,2,${b},${a},1001,2000),
      ('1','2026-12-17 00:00:01',4,15,0,${b},${a},1001,2000),
      ('2','2026-12-17 01:00:00',6,10,2,${a},${b},1000,2000),
      ('5','2026-12-17 01:00:00',6,10,2,${a},${b},1000,2000);
  `)
  try {
    const calls = (input: unknown) => filteredCalls(db, callFilters.parse(input), Date.parse(filters.to))
    function execute<T>({ sql, parameters }: { sql: string, parameters: readonly unknown[] }) {
      return sqlite.prepare(sql).all(...parameters as (string|number)[]) as T[]
    }
    const aliases = [
      { ip: '192.168.1.1', prefix: 32, name: 'SBC', port: null, color: '#334455', location: { latitude: 5, longitude: 6 } },
      { ip: '192.168.1.1', prefix: 32, name: 'TLS', port: 5061, color: '#228855' },
    ]
    const { ports: _ports, ...journal } = filters
    for (const ports of [true, false]) {
      const result = (await networkMapData({ ...filters, ports },
        execute(networkSip(calls(journal), ports).compile()), execute(networkRtp(calls(journal), ports).compile()),
        aliases, () => assert.fail('private addresses never use GeoIP'), null))!
      const sip = result.links.filter(r => r.kind === 'SIP')
      const rtp = result.links.filter(r => r.kind === 'RTP')
      assert.equal(sip.length, ports ? 3 : 2)
      assert.equal(sip.reduce((n,r) => n + r.calls, 0), 3)
      assert.equal(sip.reduce((n,r) => n + r.answered, 0), 3)
      assert.equal(sip.reduce((n,r) => n + r.seconds, 0), 36)
      assert.equal(rtp.length, ports ? 3 : 2)
      assert.equal(rtp.reduce((n,r) => n + r.streams, 0), 4)
      assert.equal(rtp.reduce((n,r) => n + r.received, 0), 204)
      assert.equal(rtp.reduce((n,r) => n + r.lost!, 0), 3)
      if (!ports) assert.equal(rtp.find(r => r.side === 'rtpA')!.calls, 2)
      else assert.deepEqual(result.nodes.find(n => n.name === 'TLS')?.location, aliases[0]!.location)
      assert.equal(result.nodes.find(n => n.address === '10.0.0.2')?.location, undefined)
      for (const link of result.links) {
        const path = mapJournalLink(result, link)!
        const query = parseJournalLink(path.slice('/calls'.length))!.query
        assert.equal(query.from, filters.from)
        assert.equal(query.to, filters.to)
        assert.equal(execute(calls(query).select('cdr.ID').compile()).length, link.calls)
        const page = networkPage(result, [link])
        assert.equal(page.nodes.length, 2)
        assert.deepEqual(page.routes, [{ kind: link.kind, from: 0, to: 1 }])
      }
    }
    sqlite.exec(`UPDATE cdr_rtp SET loss = NULL WHERE sport = 1001;
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<100001)
      INSERT INTO cdr_rtp SELECT '1','2026-12-17 00:00:00',4,1,0,${a},${b},1000,2000 FROM n`)
    const totals = execute<{streams:number, calls:number, lost:number|null}>(networkRtp(calls(journal), false).compile())
    assert.equal(totals.length, 2)
    const link = totals.find(row => row.streams === 100004)!
    assert.equal(link.calls, 2)
    assert.equal(link.lost, null)
  } finally { await db.destroy() }
})

test('incomplete endpoints, zero loss, unknown direction and query limits remain explicit', async () => {
  const stream = { calls:1, streams:1, src:1, dst:2, sourcePort:1, destinationPort:2,
    received:10, lost:null, direction:null }
  const build = (streams: Parameters<typeof networkMapData>[2]) =>
    networkMapData(filters, [], streams, [], () => undefined, null)
  const data = (await build([stream, { ...stream, src: 0 }, { ...stream, dst: null }]))!
  assert.equal(data.missing.RTP, 2)
  assert.equal(data.links.length, 1)
  assert.equal(data.links[0]!.kind === 'RTP' && data.links[0]!.lost, null)
  assert.equal(mapJournalLink(data, data.links[0]!), undefined)
  assert.equal((await build([]))!.links.length, 0)
  function* many() {
    for (let i=1; i<=20001; i++) yield { ...stream, src:i }
    assert.fail('read past overflow')
  }
  assert.equal(await build(many()), null)
  for (const patch of [{ to: filters.from }, { to:'2027-01-18T00:00:00Z' }, { ports:'1' }, { sip:'9' }, { extra:'x' }])
    assert.equal(networkFilters.safeParse({ ...filters, ...patch }).success, false)
})
