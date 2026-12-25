import { sensorPoll } from './sensor-poll.ts'
import type { RegistrationKey } from './registration-details.ts'
import { maskedRegistration, readRegistrations, type Registration } from './registration-data.ts'
import { strictestMask, type Visibility } from '../../shared/visibility.ts'
import { registrationVisibility } from './visibility.ts'

const poll = sensorPoll<Registration[]>(4000)

async function readActive(registry: Awaited<ReturnType<typeof readRegistry>>) {
  const sensors = registry.sensors.filter(s => s.enabled)
  if (!sensors.length) throw new Error('No enabled sensors')
  const results = await poll(registry.revision,sensors,async sensor => {
    const rows = await readRegistrations(managerRegisters(managerEndpoint(sensor)))
    for (const row of rows) {
      row.sensor = sensor.name
      row.sensorId = sensor.id
      row.id = sensor.id + '-' + row.id
    }
    return rows
  })
  const failed = sensors.filter((_, i) => results[i]?.status === 'rejected')
  const rows = results.flatMap(r => r.status === 'fulfilled' ? r.value : [])
  return { rows, failedIds: failed.map(s => s.id),
    sensors: sensors.map(({ id, name }) => ({ id, name })) }
}

export function visibleRegisters(snapshot: Awaited<ReturnType<typeof readActive>>, scopes?: Visibility[]) {
  const { sensor, visible } = registrationVisibility(scopes)
  const sensors = snapshot.sensors.filter(s => sensor(s.id))
  const failedIds = snapshot.failedIds.filter(sensor)
  if (sensors.length && failedIds.length === sensors.length) throw new Error('Sensors unavailable')
  const unavailable = sensors.filter(s => failedIds.includes(s.id)).map(s => s.name)
  const rows = scopes?.length ? snapshot.rows.filter(visible) : snapshot.rows
  const mask = strictestMask(...(scopes ?? []))
  return { rows: mask ? rows.map(row => maskedRegistration(row, mask)) : rows, sensors, failedIds, unavailable }
}

export async function activeRegisters(scopes: Visibility[] | undefined) {
  return visibleRegisters(await sharedRegisters(), scopes)
}

// Only for server-side detail lookups. The list and its revision must use visibleRegisters.
export async function activeRegistration(q: RegistrationKey, scopes: Visibility[] | undefined) {
  const { rows, failedIds } = await sharedRegisters()
  const { sensor, visible } = registrationVisibility(scopes)
  if (q.sensorId == null || !sensor(q.sensorId)) return
  if (failedIds.includes(q.sensorId)) throw new Error('Sensor unavailable')
  return rows.find(r => r.sensorId === q.sensorId && r.id === q.id && r.time === q.time && visible(r))
}

async function sharedRegisters() {
  return readActive(await readRegistry())
}
