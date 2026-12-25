import type { Identity } from '../../shared/access.ts'
import { auditObjects, type AuditAction, type AuditObject, type AuditResult } from '../../shared/audit.ts'
type AuditEvent = Omit<import('../../shared/audit.ts').AuditRow, 'id' | 'at'>

export type AuditContext = { action?: AuditAction, object: AuditObject, target?: string, outsideScope?: boolean }
export function auditActor(user?: Identity | null) {
  return { actor: user?.id ?? '', username: user?.name ?? '' }
}

export function auditTarget(value: unknown) {
  return typeof value === 'string' && /^(?:\d{1,20}|\d{1,10}-\d{1,20}|(?:0|[1-9]\d{0,4})-[a-f0-9]{24}|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/i.test(value) ? value : ''
}

// One record: its ID. Several: their number and the lowest ID. The full
// list would not fit one audit row, the pair still dates and sizes the loss.
export function deletedTarget(keys: { ID: string | number }[]) {
  const ids = keys.map(key => BigInt(key.ID))
  if (!ids.length) return ''
  const lowest = ids.reduce((a, b) => b < a ? b : a)
  return auditTarget(ids.length === 1 ? String(lowest) : ids.length + '-' + lowest)
}

// Never copy request paths, usernames from login attempts, arbitrary parameters or filter text.
export function auditRoute(path: string, method: string, query: Record<string, unknown>, dtmf: boolean): AuditContext {
  const section = path.split('/')[2] ?? ''
  const object = Object.hasOwn(auditObjects,section) ? section as AuditObject : 'api'
  const meta: AuditContext = { object }
  const call = /^\/api\/calls\/(\d{1,20})\/([a-z-]+)$/.exec(path)
  if (call) {
    meta.target = call[1]
    switch (call[2]) {
      case 'audio': meta.action = query.download === '1' ? 'wav' : 'play'; break
      case 'fax': case 'pcap': case 'dtmf': case 'sip': meta.action = call[2]; break
      case 'pcap-ip': meta.action = 'pcapIp'; break
      case 'dtmf-digits': meta.action = 'dtmfDigits'; break
      case 'overview': meta.action = 'details'; break
      case 'record': if (query.report === '1') meta.action = 'report'; break
      case 'notes': if (method === 'POST') meta.action = 'note'; break
    }
    return meta
  }
  switch (path) {
    case '/api/auth': if (method === 'POST') meta.action = 'login'; break
    case '/api/native-access':
    case '/api/access': if (method === 'PUT') meta.action = 'directory'; break
    case '/api/system': if (method === 'PUT') meta.action = 'system'; break
    case '/api/sensors': if (method === 'PUT') meta.action = 'sensors'; break
    case '/api/capture': if (method === 'PUT') meta.action = 'rulesApply'; break
    case '/api/directories/header-drafts': if (method === 'PUT') meta.action = 'headerDraft'; break
    case '/api/directories/header-publication': if (method === 'PUT') meta.action = 'headerPublish'; break
    case '/api/native-codebooks':
    case '/api/directories/prefixes':
    case '/api/directories/ip-rewrite':
    case '/api/directories/mail':
    case '/api/directories': if (method === 'PUT') meta.action = 'directoryUpdate'; break
    case '/api/native-aliases':
    case '/api/aliases': if (method === 'PUT') meta.action = 'aliases'; break
    case '/api/native-alerts':
    case '/api/alerts': if (method === 'PUT') meta.action = 'alerts'; break
    case '/api/native-tickets': meta.object='tickets'; if(method==='POST') meta.action='ticket'; break
    case '/api/tickets': if (method === 'POST') meta.action = 'ticket'; break
    case '/api/reports/schedule': if (method === 'PUT') meta.action = 'schedule'; break
    case '/api/reports': if (method === 'POST') meta.action = 'report'; break
    case '/api/native-directory-csv':
    case '/api/calls/export': meta.action = 'export'; break
    case '/api/calls': if (dtmf) meta.action = 'dtmfSearch'; break
    case '/api/messages/file': case '/api/registrations/pcap': case '/api/ss7/pcap':
      meta.target = auditTarget(query.id)
      meta.action = path === '/api/messages/file' && query.format === 'headers' ? 'message' : 'pcap'
  }
  return meta
}

export function auditHttpEvent(meta: AuditContext, user: Identity | null | undefined, ip: string, status: number | null): AuditEvent | undefined {
  const result: AuditResult = status === null ? 'interrupted' : meta.outsideScope || [401,403,429].includes(status) ? 'denied' :
    status >= 400 ? 'failed' : 'ok'
  if (!meta.action && result !== 'denied') return
  return { ...auditActor(user), ip, action: meta.action ?? 'denied', object: meta.object,
    target: auditTarget(meta.target), result, status }
}
