import { databaseVersion, type DatabaseEngine } from '../../shared/databaseVersion.ts'
import type { SensorConfig } from '../../shared/sensor-status.ts'

type Source = 'mysql' | 'manager'
type Status = 'ok' | 'disabled' | 'empty' | 'registry' | 'config' | 'timeout' | 'denied' | 'tls' | 'schema' | 'reply' | 'offline'
type Result = { source: Source, sensor: number | null, status: Status, ms: number | null, version: string | null, engine?: DatabaseEngine, tls?: boolean }
type DatabaseReply = {version:string, tls:boolean}
type Probe = (signal: AbortSignal) => Promise<string | DatabaseReply>
type Checks = {
  registry: () => { sensors: SensorConfig[] } | Promise<{ sensors: SensorConfig[] }>
  mysql: (signal: AbortSignal) => Promise<DatabaseReply>
  manager: (sensor: SensorConfig, signal: AbortSignal) => Promise<string>
}

// Neither driver errors nor the registry (including host names) belong in an API response.
function failure(error: unknown): Status {
  const code = (error as { code?: string } | null)?.code
  if (code === 'ETIMEDOUT' || (error instanceof Error && error.message === 'Manager timeout')) return 'timeout'
  if (code === 'ER_ACCESS_DENIED_ERROR' || code === 'ER_DBACCESS_DENIED_ERROR' ||
      code === 'ER_TABLEACCESS_DENIED_ERROR' || code === 'ER_COLUMNACCESS_DENIED_ERROR') return 'denied'
  if (code === 'ER_BAD_DB_ERROR' || code === 'ER_NO_SUCH_TABLE' || code === 'ER_BAD_FIELD_ERROR') return 'schema'
  if (code === 'HANDSHAKE_SSL_ERROR' || code === 'HANDSHAKE_NO_SSL_SUPPORT' || code === 'CERT_HAS_EXPIRED' ||
      code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' || code === 'ERR_TLS_CERT_ALTNAME_INVALID') return 'tls'
  if (code === 'CONFIG' || code === 'ENOENT' || code === 'EACCES') return 'config'
  if (error instanceof Error && ['Invalid version', 'Encrypted reply required', 'Incomplete reply',
    'Oversized manager reply'].includes(error.message)) return 'reply'
  return 'offline'
}

function skipped(status: Status, sensor: number | null = null): Result {
  return { source: 'manager', sensor, status, ms: null, version: null }
}

async function probe(source: Source, sensor: number | null, run: Probe, timeout: number): Promise<Result> {
  const started = performance.now()
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout>
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error('Timeout'))
    }, timeout)
  })
  let db: Pick<Result,'engine'|'tls'> = {}
  let status: Status
  let version: string | null = null
  try {
    const raw = await Promise.race([run(controller.signal), deadline])
    if (typeof raw !== 'string') {
      const info=databaseVersion(raw.version)
      if (info) {
        db={engine:info.engine,tls:raw.tls}
        version=info.version
      }
    } else version = /^(\d{1,6}(?:\.\d{1,6}){1,3})(?:[-+_a-zA-Z]|$)/.exec(raw)?.[1] ?? null
    status = version ? 'ok' : 'reply'
  } catch (error) {
    status = controller.signal.aborted ? 'timeout' : failure(error)
  } finally { clearTimeout(timer!) }
  return { source, sensor, status, version, ...db, ms: Math.round(performance.now() - started) }
}

export function createConnectionChecks(checks: Checks, timeout = 5000) {
  async function check() {
    const mysql = probe('mysql', null, checks.mysql, timeout)
    let managers: (Result | Promise<Result>)[]
    try {
      const { sensors } = await checks.registry()
      managers = sensors.map(sensor => sensor.enabled
        ? probe('manager', sensor.id, signal => checks.manager(sensor, signal), timeout)
        : skipped('disabled', sensor.id))
      if (!managers.length) managers.push(skipped('empty'))
    } catch { managers = [skipped('registry')] }
    const rows = await Promise.all([mysql, ...managers])
    return { rows, updated: Date.now() }
  }
  // Multiple administrators opening the page share only the in-flight check.
  let pending: ReturnType<typeof check> | undefined
  return () => pending ??= check().finally(() => { pending = undefined })
}
