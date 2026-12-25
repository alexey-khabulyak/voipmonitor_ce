import type { InternalApi } from 'nitropack/types'
import { registrationStates, type RegistrationView } from '#shared/registrations'

export type RegistrationRow = InternalApi['/api/registrations']['get']['rows'][number]
const labels: Record<number, string> = registrationStates.history

export function registrationLabel(row: { state: number, remaining?: number | null }, view: RegistrationView) {
  return view === 'active' ? (row.remaining === 0 ? 'Нет продления' : 'Активна') : labels[row.state] || 'Неизвестно'
}
export function registrationSensor(row: RegistrationRow) {
  return row.sensorId == null ? row.sensor || '—' : '#' + row.sensorId + (row.sensor ? ' · ' + row.sensor : '')
}
