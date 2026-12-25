import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Kysely, SqliteDialect } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import { exactLegMatch, legCandidate, legIdentifier, publicLeg } from '../server/utils/call-legs.ts'
import { combineFlows, type SipMessage } from '../shared/sipFlow.ts'

const leg = { caller: '101', called: '+1 (202) 555-0101', source: '192.0.2.1', destination: '192.0.2.2' }

test('a rewritten party requires a shared SIP hop, short extensions must match in full', () => {
  const other = { caller: '2101', called: '5550101', source: '192.0.2.3', destination: '192.0.2.4' }
  assert.equal(legCandidate(leg, other), null)
  assert.equal(legCandidate(leg, { ...other, source: leg.destination }), 'called')
  assert.equal(legCandidate(leg, { ...other, caller: leg.caller }), 'numbers')
  assert.equal(legCandidate(leg, { ...leg, destination: leg.source, called: null }), 'caller')
  const empty = { caller: 'anonymous', called: null, source: null, destination: null }
  assert.equal(legCandidate(empty, empty), null)
  assert.equal(legCandidate({ ...empty, called: '101' }, { ...empty, called: '101' }), null)
})

test('masked exact and possible legs expose only the CDR key, metrics, reason and masked parties', () => {
  const key = { ID:'123', calldate:'2026-12-17 16:17:51', duration:0, lastSIPresponseNum:486 }
  const row = { ...key, ...leg, caller:'+12025550123', called:'1001', callId:'private-id', header:'private-header', extra:'1001' }
  for (const reason of ['callId','original','header','caller','called','numbers'] as const) {
    const input = { ...row, reason }
    assert.deepEqual(publicLeg(input,'last4'),{ ...key, reason, caller:'****0123', called:'****01' })
    assert.deepEqual(publicLeg(input,'last2'),{ ...key, reason, caller:'****23', called:'****01' })
    assert.deepEqual(publicLeg(input,'hidden'),{ ...key, reason, caller:'****', called:'****' })
    assert.deepEqual(publicLeg(input),{ ...key, reason, caller:row.caller, called:row.called,
      callId:row.callId, source:leg.source, destination:leg.destination })
  }
  assert.deepEqual(publicLeg({ ...row, caller:'sip:1001', called:null, reason:'header' },'last2'),
    { ...key, reason:'header', caller:'****', called:null })
})

test('matching uses original numbers even when visible endings are identical', () => {
  const first = { ...leg, caller:'1001', called:'1002' }
  const second = { ...leg, caller:'2001', called:'2002' }
  assert.equal(legCandidate(first,second),null)
  assert.equal(legCandidate(first,{ ...first, source:'192.0.2.3' }),'numbers')
})

test('placeholder identifiers are ignored and SIP Call-ID retains case', () => {
  for (const id of [null, '', '  ', '0', '-', 'UNKNOWN', 'null', 'N/A', 'anonymous']) assert.equal(legIdentifier(id), null)
  assert.notEqual(legIdentifier('ABC@test'), legIdentifier('abc@test'))
})

test('exact SQL joins an original Call-ID without a header to every branch in both directions', async () => {
  const sqlite = new DatabaseSync(':memory:')
  const db = new Kysely<Schema>({ dialect: new SqliteDialect({ database: sqlite }) })
  try {
    sqlite.exec(`
      CREATE TABLE cdr_next(cdr_ID INTEGER, fbasename TEXT COLLATE NOCASE, match_header TEXT COLLATE NOCASE);
      INSERT INTO cdr_next VALUES (1,'Root-A@test',NULL), (2,'Branch-B','Root-A@test'), (3,'Branch-C','Root-A@test'),
        (4,'Else','root-a@test'), (5,NULL,''), (6,'','unknown'), (7,NULL,'Root-A@test '),
        (8,'Other','shared-uuid'), (9,'Other','shared-uuid'), (10,NULL,'shared-uuid'),
        (12,'Café',NULL),(13,'Other-13','Café'),(14,'Other-14','Café ');
    `)
    function find(id: number, callId: string | null, header: string | null, field:'n.fbasename'|'n.custom_header__Call-ID'='n.fbasename') {
      const match = exactLegMatch({ callId, header }, field)
      if (!match) return []
      const q = db.selectFrom('cdr_next as n').select(['n.cdr_ID', match.reason])
        .where('n.cdr_ID', '!=', String(id)).where(match.condition).orderBy('n.cdr_ID').compile()
      assert.doesNotMatch(q.sql, /hex\(/i)
      assert.match(q.sql, /"n"\."(?:fbasename|custom_header__Call-ID)" in \(\?/)
      assert.match(q.sql, /n\.match_header in \(\?/)
      // SQLite calls its binary cast BLOB.
      return sqlite.prepare(q.sql.replaceAll(' as binary)', ' as blob)')).all(...q.parameters as string[]).map(row => [row.cdr_ID, row.reason])
    }
    assert.deepEqual(find(12,'Café',null), [[13,'original']])
    assert.deepEqual(find(1,'Root-A@test',null), [[2,'original'],[3,'original']])
    assert.deepEqual(find(2,'Branch-B','Root-A@test'), [[1,'original'],[3,'header']])
    assert.deepEqual(find(3,'Branch-C','Root-A@test'), [[1,'original'],[2,'header']])
    assert.deepEqual(find(8,'Other','shared-uuid'), [[9,'callId'],[10,'header']])
    assert.deepEqual(find(10,null,'shared-uuid'), [[8,'header'],[9,'header']])
    assert.deepEqual(find(4,'Else','root-a@test'), [])
    assert.deepEqual(find(5,null,''), [])
    assert.deepEqual(find(6,'','unknown'), [])
    assert.deepEqual(find(11,'unrelated','unknown'), [])
    sqlite.exec(`ALTER TABLE cdr_next ADD COLUMN "custom_header__Call-ID" TEXT;
      UPDATE cdr_next SET "custom_header__Call-ID"=fbasename, fbasename='renamed';`)
    assert.deepEqual(find(2,'Branch-B','Root-A@test','n.custom_header__Call-ID'), [[1,'original'],[3,'header']])
    assert.deepEqual(find(8,'Other','shared-uuid','n.custom_header__Call-ID'), [[9,'callId'],[10,'header']])
  } finally { await db.destroy() }
})

test('combined timeline retains microseconds, ties, flags and per-leg retransmissions', () => {
  const msg: SipMessage = { time: 1700000000000001, from: 'a', to: 'b', transport: 'UDP', method: 'INVITE',
    code: null, label: 'INVITE', cseq: '1', repeated: false, truncated: false, headers: '', body: '', sdp: false }
  const flow = combineFlows([
    { leg: '#1', flow: { messages: [msg], skipped: 2, partial: false, limited: true } },
    { leg: '#2', flow: { messages: [{ ...msg, time: msg.time - 1 }, { ...msg, repeated: true }], skipped: 1, partial: true, limited: false } },
  ])
  assert.deepEqual(flow.messages.map(m => [m.leg, m.repeated]), [['#2', false], ['#1', false], ['#2', true]])
  assert.equal(flow.skipped, 3)
  assert.ok(flow.partial && flow.limited)
  assert.equal(msg.leg, undefined)
})
