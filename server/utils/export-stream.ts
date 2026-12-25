import type { CompiledQuery } from 'kysely'
import type { Pool, PoolConnection } from 'mysql2'

type ReadPool = Pick<Pool, 'getConnection'>
type Stop = (threadId: number) => Promise<void>
type Query<T> = { compile(): CompiledQuery<T> }

async function borrow(pool: ReadPool, signal: AbortSignal) {
  signal.throwIfAborted()
  const connection = await new Promise<PoolConnection>((resolve, reject) =>
    pool.getConnection((err, conn) => err ? reject(err) : resolve(conn)))
  if (signal.aborted) {
    connection.release()
    signal.throwIfAborted()
  }
  return connection
}

// Never reuse a session with unread packets or a pending KILL QUERY, even if
// MySQL finishes the SELECT while the control connection is still opening.
function session(connection: PoolConnection, signal: AbortSignal, stop: Stop) {
  let stopping: Promise<void> | undefined
  const cancel = () => {
    stopping ??= stop(connection.threadId).catch(() => {
      console.warn('Read query cancellation unavailable')
    })
  }
  async function* rows<T>(query: CompiledQuery<T>): AsyncGenerator<T> {
    signal.throwIfAborted()
    if (stopping) throw new Error('Read interrupted')
    const command = connection.query(query.sql, [...query.parameters])
    // mysql2 detaches its stream listener when the consumer stops. A later
    // interruption error must still have a listener on the query itself.
    command.on('error', () => {})
    const stream = command.stream()
    const interrupt = () => {
      cancel()
      stream.destroy(signal.reason)
    }
    signal.addEventListener('abort', interrupt, { once: true })
    let complete = false
    try {
      for await (const row of stream) {
        signal.throwIfAborted()
        yield row
      }
      signal.throwIfAborted()
      complete = stream.readableEnded
    } finally {
      signal.removeEventListener('abort', interrupt)
      if (!complete) cancel()
    }
  }
  return { rows, cancel, interrupted: () => !!stopping, async discard() {
    await stopping
    connection.destroy()
  } }
}

export type Snapshot = {
  stream<T>(query: Query<T>): AsyncGenerator<T>
  all<T>(query: Query<T>): Promise<T[]>
}

export async function readSnapshot<T>(pool: ReadPool, stop: Stop, signal: AbortSignal,
  run: (snapshot: Snapshot) => Promise<T>) {
  const connection = await borrow(pool, signal)
  const reader = session(connection, signal, stop)
  const db = connection.promise()
  let committed = false
  try {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
    await db.query('START TRANSACTION READ ONLY')
    signal.throwIfAborted()
    const result = await run({
      stream: query => reader.rows(query.compile()),
      all: query => Array.fromAsync(reader.rows(query.compile())),
    })
    signal.throwIfAborted()
    if (!reader.interrupted()) {
      await db.query('COMMIT')
      committed = true
    }
    return result
  } finally {
    if (committed) connection.release()
    else await reader.discard()
  }
}

export async function* streamExport<T>(pool: ReadPool, query: CompiledQuery<T>,
  signal: AbortSignal, stop: Stop,
  limit?: (connection: PoolConnection, exporting: boolean) => Promise<void>): AsyncGenerator<T> {
  const connection = await borrow(pool, signal)
  const reader = session(connection, signal, stop)
  let complete = false
  try {
    await limit?.(connection, true)
    yield* reader.rows(query)
    complete = !reader.interrupted()
  } finally {
    if (complete && await (limit?.(connection, false).then(() => true, () => false) ?? true)) connection.release()
    else {
      reader.cancel()
      await reader.discard()
    }
  }
}
