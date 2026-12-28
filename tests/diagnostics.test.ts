import test from 'node:test'
import assert from 'node:assert/strict'
import { createConnectionChecks } from '../server/utils/connection-checks.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { canVisit, type Identity } from '../shared/access.ts'

const sensor = { id: 1, name: 'Private name', host: '192.0.2.1', port: 5029, enabled: true }
const registry = () => ({ sensors: [sensor, { ...sensor, id: 2, enabled: false }, { ...sensor, id: 3 }] })

test('diagnostics requires unrestricted sensor administration and GET only', () => {
  const identity: Identity = { id: '1', name: 'owner', pending: false, grants: ['sensors'] }
  assert.ok(canVisit(identity, '/diagnostics'))
  assert.ok(!canVisit({ ...identity, grants: ['charts', 'live'] }, '/diagnostics'))
  assert.ok(!canVisit({ ...identity, restricted: true }, '/diagnostics'))
  assert.ok(!canVisit({ ...identity, numberMask: 'hidden' }, '/diagnostics'))
  assert.deepEqual(apiRights('/api/diagnostics', 'GET', {}), ['sensors'])
  assert.equal(apiRights('/api/diagnostics', 'GET', {}, true), null)
  assert.equal(apiRights('/api/diagnostics', 'GET', {}, false, true), null)
  assert.equal(apiRights('/api/diagnostics', 'POST', {}), null)
})

test('overlapping checks share probes, disabled sensors are skipped, sensitive data is not returned', async () => {
  const calls: number[] = []
  const check = createConnectionChecks({
    registry,
    mysql: async () => ({version:'8.4.4-Private',tls:true}),
    manager: async s => {
      calls.push(s.id)
      if (s.id === 3) throw new Error('Private settings 192.0.2.1 password')
      return '2026.11.0-Private'
    },
  })
  const [a,b] = await Promise.all([check(),check()])
  assert.equal(a,b)
  assert.deepEqual(calls, [1,3])
  assert.deepEqual(a.rows.map(r => [r.source,r.sensor,r.status,r.version]), [
    ['mysql',null,'ok','8.4.4'], ['manager',1,'ok','2026.11.0'], ['manager',2,'disabled',null],
    ['manager',3,'offline',null],
  ])
  assert.equal(a.rows[0]!.engine,'MySQL')
  assert.equal(a.rows[0]!.tls,true)
  assert.equal(a.rows[2]!.ms, null)
  assert.ok(a.rows[0]!.ms! >= 0)
  assert.doesNotMatch(JSON.stringify(a), /192\.0|Private|password|5029/)
  await check()
  assert.deepEqual(calls, [1,3,1,3])
})

test('timeout aborts slow connections, preserves healthy results and releases the next check', async () => {
  let slow = true, aborted = 0
  function hang(signal: AbortSignal) {
    return new Promise<string>(() => signal.addEventListener('abort', () => { aborted++ }, { once: true }))
  }
  const check = createConnectionChecks({
    registry, mysql: async signal => ({version:slow ? await hang(signal) : '8.0.1',tls:false}),
    manager: async (s,signal) => slow && s.id === 1 ? hang(signal) : '1.2',
  }, 25)
  assert.deepEqual((await check()).rows.map(r => r.status), ['timeout','timeout','disabled','ok'])
  assert.equal(aborted, 2)
  slow = false
  assert.deepEqual((await check()).rows.map(r => r.status), ['ok','ok','disabled','ok'])
})

test('unreadable registry and missing sensors leave MySQL independent, errors are classified without raw text', async () => {
  for (const [code,status] of [['ER_ACCESS_DENIED_ERROR','denied'],['ER_TABLEACCESS_DENIED_ERROR','denied'],
    ['HANDSHAKE_SSL_ERROR','tls'],['ER_NO_SUCH_TABLE','schema'],['ETIMEDOUT','timeout'],['ENOENT','config']]) {
    const check = createConnectionChecks({
      registry: () => { throw new Error('Private path') },
      mysql: async () => { throw Object.assign(new Error('Private SQL'), { code }) },
      manager: async () => '1.0',
    })
    const data = await check()
    assert.deepEqual(data.rows.map(row => row.status), [status, 'registry'])
    assert.doesNotMatch(JSON.stringify(data), /Private/)
  }
  const empty = createConnectionChecks({
    registry: () => ({ sensors: [] }), mysql: async () => ({version:'unexpected Private',tls:false}), manager: async () => '1.0',
  })
  assert.deepEqual((await empty()).rows.map(row => row.status), ['reply', 'empty'])
})

test('MariaDB diagnostics show the actual version and transport without server labels',async()=>{
  const check=createConnectionChecks({
    registry:()=>({sensors:[]}),
    mysql:async()=>({version:'5.5.5-11.4.14-MariaDB-Private',tls:false}),
    manager:async()=> '1.0',
  })
  const {rows}=await check()
  assert.equal(rows[0]?.engine,'MariaDB')
  assert.equal(rows[0]?.version,'11.4.14')
  assert.equal(rows[0]?.tls,false)
  assert.doesNotMatch(JSON.stringify(rows),/Private/)
})
