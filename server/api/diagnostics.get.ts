import { createConnection as openSocket } from 'node:net'
import { createConnection, type RowDataPacket } from 'mysql2/promise'
import { createConnectionChecks } from '../utils/connection-checks'

const check = createConnectionChecks({
  registry: () => readRegistry(),
  async mysql(signal) {
    const config = useRuntimeConfig()
    const options = mysqlOptions()
    // A fresh connection exercises login and permissions without reserving a CDR pool slot.
    const stream = openSocket({ host: options.host, port: options.port, signal })
    try {
      const connection = await createConnection({ ...options, stream })
      try {
        await connection.query('SELECT ID, calldate FROM cdr LIMIT 0')
        const [rows] = await connection.query<RowDataPacket[]>('SELECT VERSION() AS version')
        return String(rows[0]?.version ?? '')
      } finally { await connection.end() }
    } finally { stream.destroy() }
  },
  async manager(sensor, signal) {
    let endpoint
    try { endpoint = managerEndpoint(sensor) }
    catch { throw Object.assign(new Error('Manager configuration'), { code: 'CONFIG' }) }
    return managerText(endpoint, 'getversion', signal)
  },
})

export default defineEventHandler(() => check())
