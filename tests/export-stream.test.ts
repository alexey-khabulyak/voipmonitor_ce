import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { EventEmitter } from 'node:events'
import { CompiledQuery } from 'kysely'
import type { Pool } from 'mysql2'
import { readSnapshot, streamExport } from '../server/utils/export-stream.ts'

function fixture() {
  const events: string[] = []
  const rows = new Readable({ objectMode: true, read() {} })
  const command = Object.assign(new EventEmitter(), {stream: () => rows})
  const controller = new AbortController()
  const connection = {
    query: () => command, threadId: 7,
    promise: () => ({ query: async (sql: string) => { events.push(sql) } }),
    release: () => events.push('release'), destroy: () => events.push('destroy'),
  }
  const pool = { getConnection: (done: Function) => done(null, connection) } as unknown as Pool
  const stop = Promise.withResolvers<void>()
  const iter = streamExport(pool, CompiledQuery.raw('select 1'), controller.signal, async id => {
    events.push('stop ' + id)
    await stop.promise
  })
  const snapshot = () => readSnapshot(pool, async id => { events.push('stop ' + id); await stop.promise },
    controller.signal, async reader => {
      for await (const _ of reader.stream({ compile: () => CompiledQuery.raw('select 1') })) return null
      return 'complete'
    })
  return { rows, events, command, controller, stop, iter, snapshot }
}

test('an aggregate limit stops an unfinished query before discarding its read-only snapshot', async () => {
  const { rows, events, snapshot, stop } = fixture()
  rows.push({ n: 1 })
  const result = snapshot()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(events, ['SET TRANSACTION ISOLATION LEVEL REPEATABLE READ', 'START TRANSACTION READ ONLY', 'stop 7'])
  stop.resolve()
  assert.equal(await result, null)
  assert.deepEqual(events.slice(2), ['stop 7', 'destroy'])
})

test('disconnect before the first analytics row stops the active SELECT and discards the snapshot', async () => {
  const { events, controller, stop, snapshot } = fixture()
  const pending = snapshot()
  await new Promise(resolve => setImmediate(resolve))
  controller.abort()
  stop.resolve()
  await assert.rejects(pending, {name:'AbortError'})
  assert.deepEqual(events.slice(2), ['stop 7', 'destroy'])
})

test('only a complete snapshot commits and returns to the bounded pool', async () => {
  const { rows, events, snapshot } = fixture()
  rows.push(null)
  assert.equal(await snapshot(), 'complete')
  assert.deepEqual(events.slice(2), ['COMMIT', 'release'])
})

test('complete CSV returns a fully drained connection to the pool', async () => {
  const { rows, events, iter } = fixture()
  rows.push({ n: 1 })
  rows.push(null)
  assert.deepEqual(await Array.fromAsync(iter), [{n:1}])
  assert.deepEqual(events,['release'])
})

test('interrupted CSV owns its connection until cancellation settles and never releases it for reuse', async () => {
  for (const beforeFirst of [true,false]) {
    const { rows, events, iter, controller, stop, command } = fixture()
    const first = iter.next()
    if (beforeFirst) await new Promise(resolve => setImmediate(resolve))
    else { rows.push({ n: 1 }); await first }
    controller.abort()
    const done = beforeFirst ? assert.rejects(first,{name:'AbortError'}) : iter.return(undefined)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(events,['stop 7'])
    stop.resolve()
    await done
    command.emit('error',new Error('interrupted'))
    assert.deepEqual(events,['stop 7','destroy'])
  }
})

test('CSV raises the statement limit for its own query and restores it before reuse', async () => {
  for (const restored of [true,false]) {
    const events: string[] = []
    const rows = Readable.from([{ n: 1 }])
    const command = Object.assign(new EventEmitter(), {stream: () => rows})
    const connection = {
      query: () => { events.push('query'); return command }, threadId: 7,
      release: () => events.push('release'), destroy: () => events.push('destroy'),
    }
    const pool = { getConnection: (done: Function) => done(null, connection) } as unknown as Pool
    const iter = streamExport(pool, CompiledQuery.raw('select 1'), new AbortController().signal,
      async id => { events.push('stop ' + id) }, async (_, exporting) => {
        events.push(exporting ? 'export limit' : 'read limit')
        if (!exporting && !restored) throw new Error('lost')
      })
    assert.deepEqual(await Array.fromAsync(iter), [{n:1}])
    assert.deepEqual(events, ['export limit','query','read limit', ...(restored ? ['release'] : ['stop 7','destroy'])])
  }
})
