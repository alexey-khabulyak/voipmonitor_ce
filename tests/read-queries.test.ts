import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { Pool } from 'mysql2'
import { analyticsFailure, boundedReadPool, readLifetime, withRead, statementTimedOut } from '../server/utils/read-queries.ts'

test('read pool waits for session limits, reuses configured connections and discards failures', async () => {
  const commands: string[] = []
  let destroyed = 0
  let finish: (error?: Error | null) => void
  function raw() {
    return { destroy: () => destroyed++, query(sql: string, done: typeof finish) {
      commands.push(sql)
      finish = done
    } }
  }
  let conn = raw()
  const pool = boundedReadPool({ getConnection: (done: Function) => done(null, conn) } as unknown as Pool)
  let calls = 0
  const get = () => new Promise((resolve,reject) => pool.getConnection((err, result) => {
    calls++
    if (err) reject(err)
    else resolve(result)
  }))
  const first = get()
  assert.equal(calls,0)
  assert.match(commands[0]!, /group_concat_max_len = 65535, max_execution_time = 30000/)
  finish!(null)
  assert.equal(await first,conn)
  assert.equal(await get(),conn)
  assert.equal(commands.length,1)
  conn = raw()
  const second = get()
  finish!(Object.assign(new Error(), {code:'ER_UNKNOWN_SYSTEM_VARIABLE'}))
  assert.match(commands.at(-1)!, /max_statement_time = 30/)
  finish!(null)
  assert.equal(await second,conn)
  conn = raw()
  const failed = get()
  finish!(new Error('setup failed'))
  await assert.rejects(failed,/setup failed/)
  assert.equal(destroyed,1)
})

test('read cancellation works before query, on disconnect, and on sibling failure', () => {
  const res = Object.assign(new EventEmitter(), {destroyed:false})
  const first = readLifetime(res)
  assert.equal(first.options.inflightQueryAbortStrategy,'cancel query')
  assert.ok(!first.options.signal.aborted)
  res.emit('close')
  assert.ok(first.options.signal.aborted)
  first.close()
  const next = readLifetime(res)
  next.close()
  assert.ok(next.options.signal.aborted)
  assert.equal(res.listenerCount('close'),0)
  res.destroyed = true
  assert.ok(readLifetime(res).options.signal.aborted)
})

test('analytics release the close listener on success, error and client disconnect', async () => {
  const res = Object.assign(new EventEmitter(), {destroyed:false})
  await withRead(res, async ({ signal }) => {
    res.emit('close')
    assert.ok(signal.aborted)
  })
  assert.equal(res.listenerCount('close'), 0)
  await assert.rejects(withRead(res, async () => { throw new Error('test') }), /test/)
  assert.equal(res.listenerCount('close'), 0)
  res.destroyed = true
  await assert.rejects(withRead(res, async () => assert.fail()), {name:'AbortError'})
  await withRead(undefined, async ({ signal }) => assert.ok(!signal.aborted))
})

test('a statement stopped by the read limit asks for a narrower selection, an outage stays an outage', () => {
  const error = console.error
  const logged: unknown[][] = []
  console.error = (...args: unknown[]) => { logged.push(args) }
  try {
    for (const code of ['ER_QUERY_TIMEOUT','ER_STATEMENT_TIMEOUT']) {
      assert.ok(statementTimedOut({ code }))
      assert.equal(analyticsFailure({ code }, 'Charts failed', 'Charts unavailable').statusCode, 413)
    }
    for (const errno of [1969,3024]) {
      assert.ok(statementTimedOut({ errno, code:undefined }))
      assert.equal(analyticsFailure({ errno }, 'Charts failed', 'Charts unavailable').statusCode,413)
    }
    assert.ok(!statementTimedOut({ code:'ER_QUERY_INTERRUPTED', errno:1317 }))
    assert.ok(!statementTimedOut(null))
    const outage = analyticsFailure({ code:'ECONNREFUSED' }, 'Charts failed', 'Charts unavailable')
    assert.equal(outage.statusCode, 503)
    assert.equal(outage.statusMessage, 'Charts unavailable')
    assert.deepEqual(logged, [['Charts failed','ECONNREFUSED']])
  } finally { console.error = error }
})
