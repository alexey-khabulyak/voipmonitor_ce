import type { H3Event } from 'h3'
import { auditRoute, type AuditContext } from './audit-policy'

export function beginAudit(event: H3Event, path: string) {
  const query = getQuery(event)
  const meta = auditRoute(path, event.method, query, !!getHeader(event, 'x-cdr-dtmf') || usesDtmf(query))
  event.context.audit = meta
}

export function markAudit(event: H3Event, values: Partial<AuditContext>) {
  Object.assign(event.context.audit, values)
}
