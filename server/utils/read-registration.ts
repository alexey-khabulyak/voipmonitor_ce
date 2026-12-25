import type { H3Event } from 'h3'
import { markAudit } from './audit-http'
import { registrationVisibility } from './visibility'
import type { RegistrationAnchor, RegistrationKey, RegistrationMatch } from './registration-details'
import type { RegistrationTab, RegistrationTechnical } from '../../shared/registrations'
import type { RegistrationFile } from './registration-file'

export async function readRegistration(event: H3Event, q: RegistrationKey & { tab?: RegistrationTab }) {
  const { scopes, numberMask } = event.context.identity
  function missing(): never {
    if (scopes?.length) markAudit(event, { outsideScope: true })
    throw createError({ statusCode:404, statusMessage:'Registration missing or changed' })
  }
  if (!registrationVisibility(scopes).sensor(q.sensorId)) missing()
  const matching = numberMask && (q.tab === 'history' || q.tab === 'failed' || q.tab === 'calls')
  let row: (RegistrationAnchor & { file: RegistrationFile }) | { technical: RegistrationTechnical } | { match: RegistrationMatch } | undefined
  try {
    if (q.view === 'active') {
      const active = await activeRegistration(q, scopes)
      if (active?.sip && matching) {
        const { source, registrar, domain, sip } = active
        row = { match: { source, registrar, domain, sip } }
      } else if (active && numberMask) row = { technical: registrationTechnical(active, Date.now()) }
      else if (active?.sip) row = { ...active, sip:active.sip, file:registrationFile(active.capture) }
    } else if (matching) {
      const record = (await registrationMatchSql(q, scopes).execute(database())).rows[0]
      if (record) {
        const { source, registrar, domain, ...sip } = record
        row = { match: { source, registrar, domain, sip } }
      }
    } else if (numberMask) {
      const record = (await registrationTechnicalSql(q, scopes).execute(database())).rows[0]
      if (record) row = { technical: registrationTechnical(record, Date.now()) }
    } else {
      const record = (await registrationAnchorSql(q, scopes).execute(database())).rows[0]
      if (record) {
        const { source, registrar, domain, fname, spool, expired, ...sip } = record
        row = { source, registrar, domain, sip, file:registrationFile({ fname, spool, expired }) }
      }
    }
  } catch {
    throw createError({ statusCode:503, statusMessage:'Registration source unavailable' })
  }
  if (!row) missing()

  return row
}
