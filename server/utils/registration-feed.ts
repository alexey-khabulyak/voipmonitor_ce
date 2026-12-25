import { createHash } from 'node:crypto'
import type { visibleRegisters } from './active-registers.ts'
import { createRevisionFeed } from './journal-feed.ts'

// Count down in the browser. Refresh the page only when the visible list,
// a sensor state or the "due" status used in filters and sorting changes.
export function registrationVersion(snapshot: ReturnType<typeof visibleRegisters>, now:number) {
  const { rows, sensors, failedIds } = snapshot
  const hash = createHash('sha256').update(JSON.stringify([sensors,failedIds]))
  for (const { sip, capture, ...row } of rows)
    hash.update(JSON.stringify({ ...row, due: row.expiresAt != null && row.expiresAt <= now }))
  return hash.digest('hex')
}

export const subscribeRegistrations = createRevisionFeed('registrations.active', async scopes =>
  registrationVersion(await activeRegisters(scopes),Date.now()))
