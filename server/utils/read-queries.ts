import type { ServerResponse } from 'node:http'
import type { Pool } from 'mysql2'
import { createError } from 'h3'

// MySQL reports its own limit as 3024, MariaDB as 1969.
export function statementTimedOut(error: unknown) {
  const { code, errno } = (error ?? {}) as { code?: string, errno?: number }
  // mysql2 has no symbolic name for MariaDB error 1969.
  return errno === 3024 || errno === 1969 || code === 'ER_QUERY_TIMEOUT' || code === 'ER_STATEMENT_TIMEOUT'
}

// A selection too large to read in time is the user's to narrow, like one
// that exceeds an aggregate limit. Anything else is an outage.
export function analyticsFailure(error: unknown, log: string, statusMessage: string) {
  if (error instanceof Error && error.name === 'AbortError') return createError({ statusCode: 499 })
  if (statementTimedOut(error)) return createError({ statusCode: 413, statusMessage: 'Narrow the period or filters' })
  console.error(log, (error as { code?: string } | null)?.code)
  return createError({ statusCode: 503, statusMessage })
}

export const readSeconds = 30
// The server also counts the time it spends sending rows, so a streamed
// CSV needs its own allowance while it owns a connection.
export const exportSeconds = 1800

type Session = { query(sql: string, done: (error: (Error & { code?: string }) | null) => void): unknown }
export function limitStatements(connection: Session, seconds: number, done: (error: Error | null) => void, also = '') {
  connection.query('SET SESSION ' + also + 'max_execution_time = ' + seconds * 1000, error => {
    // MariaDB expresses its per-statement limit in seconds.
    if (error?.code === 'ER_UNKNOWN_SYSTEM_VARIABLE')
      connection.query('SET SESSION ' + also + 'max_statement_time = ' + seconds, done)
    else done(error)
  })
}

// Configure each physical session before any reader can borrow it.
// DTMF sequence searches need more than the default 1024 bytes.
export function boundedReadPool(pool: Pool): Pick<Pool, 'getConnection' | 'end'> {
  const ready = new WeakSet<object>()
  return {
    end: done => pool.end(done),
    getConnection(done) {
      pool.getConnection((err, connection) => {
        if (err || ready.has(connection)) return done(err, connection)
        const configured = (error: Error | null) => {
          if (error) connection.destroy()
          else ready.add(connection)
          done(error, connection)
        }
        limitStatements(connection, readSeconds, configured, 'group_concat_max_len = 65535, ')
      })
    },
  }
}

export type ReadResponse = Pick<ServerResponse, 'destroyed' | 'once' | 'off'>

export async function withRead<T>(res: ReadResponse | undefined,
  run: (options: ReturnType<typeof readLifetime>['options']) => Promise<T>) {
  const read = readLifetime(res)
  try {
    read.options.signal.throwIfAborted()
    return await run(read.options)
  } finally { read.close() }
}

export function readLifetime(res?: ReadResponse) {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  if (res?.destroyed) cancel()
  else res?.once('close', cancel)
  return {
    options: { signal: controller.signal, inflightQueryAbortStrategy: 'cancel query' as const },
    close() {
      res?.off('close', cancel)
      // A failure in either parallel query must also cancel its sibling.
      cancel()
    },
  }
}
