import { canViewFax, type Identity, type Permission } from '../../shared/access.ts'

// Exact paths only. New API handlers require an explicit policy before becoming accessible.
export function apiRights(path: string, method: string, query: Record<string, unknown>, restricted = false, masked = false, identity?:Identity): Permission[] | null {
  if (path === '/api/native-tickets' || path === '/api/native-ticket-attachment')
    return identity?.provider==='voipmonitor' && !restricted && !masked && !identity.restricted && !identity.numberMask &&
      (method==='GET' || (path==='/api/native-tickets' && method==='POST')) ? ['tickets','calls','details'] : null
  if (path === '/api/native-alerts') {
    if (identity?.provider!=='voipmonitor' || restricted || masked || identity.restricted || identity.numberMask) return null
    const rights=identity.nativeActions
    return (method==='GET' && (rights?.alertEdit || rights?.alertSent)) || (method==='PUT' && rights?.alertEdit) ? [] : null
  }
  if (path === '/api/system') return !restricted && !masked && method==='GET' ? ['system'] : null
  // Native CDR → CSV is part of can_cdr. Do not grant unrelated exports.
  if (path === '/api/calls/export') {
    if (method!=='POST') return null
    return identity?.provider==='voipmonitor' ? ['calls'] : null
  }
  if (path === '/api/reports' && identity?.provider==='voipmonitor')
    return method==='POST' && identity.nativeActions?.manualReport===true ? [] : null
  if (path === '/api/native-directory-csv') {
    if (method!=='POST' || identity?.provider!=='voipmonitor' || restricted || masked || identity.restricted || identity.numberMask) return null
    if (query.kind==='hostname') return ['aliases']
    return identity.nativeActions?.codebooks?.some(kind=>kind===query.kind) ? [] : null
  }
  if (path === '/api/native-codebooks') {
    if (identity?.provider!=='voipmonitor' || restricted || masked || identity.restricted || identity.numberMask ||
        !identity.nativeActions?.codebooks?.some(kind=>kind===query.kind)) return null
    return method==='GET' || (method==='PUT' && identity.nativeActions.codebookEdit) ? [] : null
  }
  if (path === '/api/native-aliases') return identity?.provider==='voipmonitor' && !restricted && !masked &&
    (method==='GET' || method==='PUT') ? ['aliases'] : null
  if (path === '/api/aliases' && identity?.provider==='voipmonitor') return method==='GET' ? [] : null
  if (path === '/api/native-report-delete') {
    return !masked && identity?.provider==='voipmonitor' && !identity.pending && !identity.numberMask &&
      identity.nativeActions?.reportDefinitions && (method==='GET' || method==='POST') ? [] : null
  }
  if (path === '/api/native-report-copy') {
    return !masked && identity?.provider==='voipmonitor' && !identity.pending && !identity.numberMask &&
      identity.nativeActions?.reportDefinitions && identity.nativeActions.reportCreate &&
      (method==='GET' || method==='POST') ? [] : null
  }
  if (path === '/api/native-report-parameters') {
    return !masked && identity?.provider==='voipmonitor' && !identity.pending && !identity.numberMask &&
      identity.nativeActions?.reportDefinitions && identity.nativeActions.reportParameters &&
      (method==='GET' || method==='PUT') ? [] : null
  }
  if (path === '/api/native-report-archive') {
    return method==='GET' && !masked && !restricted && identity?.provider==='voipmonitor' &&
      !identity.pending && !identity.numberMask && !identity.restricted &&
      identity.nativeActions?.sentReports && identity.nativeActions.reportArchive ? [] : null
  }
  if (path === '/api/native-report-run') {
    return (method==='GET' || method==='POST') && !masked && identity?.provider==='voipmonitor' &&
      !identity.pending && !identity.numberMask && identity.nativeActions?.reportDefinitions &&
      (identity.nativeActions.reportSend || identity.nativeActions.reportToggle) ? ['calls'] : null
  }
  if (path === '/api/native-report-preview') {
    return method==='GET' && !masked && identity?.provider==='voipmonitor' && !identity.pending && !identity.numberMask &&
      identity.nativeActions?.reportDefinitions && identity.nativeActions.reportPreview ? ['calls'] : null
  }
  if (path === '/api/native-report-output') {
    return !masked && identity?.provider==='voipmonitor' && !identity.pending && !identity.numberMask &&
      identity.nativeActions?.reportDefinitions && identity.nativeActions.reportOutput &&
      (method==='GET' || method==='PUT') ? [] : null
  }
  if (path === '/api/native-report-schedule') {
    return !masked && identity?.provider==='voipmonitor' && !identity.pending && !identity.numberMask &&
      identity.nativeActions?.reportDefinitions && identity.nativeActions.reportSchedule &&
      (method==='GET' || method==='PUT') ? [] : null
  }
  if (path === '/api/native-report-settings') {
    if (masked || identity?.provider !== 'voipmonitor' || identity.pending || identity.numberMask ||
        !identity.nativeActions?.reportDefinitions || !identity.nativeActions.reportSettings ||
        (method!=='GET' && method!=='PUT')) return null
    if (!identity.nativeActions.reportSettings.admin) return []
    return restricted || identity.restricted ? null : ['users','groups']
  }
  if (path === '/api/native-report-access') {
    if (masked || identity?.provider !== 'voipmonitor' || identity.pending || identity.numberMask ||
        !identity.nativeActions?.reportDefinitions || !identity.nativeActions.reportSharing ||
        (method!=='GET' && method!=='PUT')) return null
    return identity.nativeActions.reportSharing==='admin' ? restricted || identity.restricted ? null : ['users','groups'] : []
  }
  if (path === '/api/native-reports') {
    if (masked || identity?.provider !== 'voipmonitor') return null
    if (method === 'PUT') return query.view === 'definitions' && identity.nativeActions?.reportDefinitions && identity.nativeActions.reportRename ? [] : null
    if (method === 'POST') return query.view === 'definitions' && identity.nativeActions?.reportDefinitions && identity.nativeActions.reportCreate ? [] : null
    if (method !== 'GET') return null
    if (query.view === 'sent' && identity.nativeActions?.sentReports) return []
    if (query.view === 'definitions' && identity.nativeActions?.reportDefinitions) return []
    return null
  }
  if (path === '/api/calls/codebooks') return method==='GET' && !masked && identity?.provider==='voipmonitor'
    && !identity.nativeActions?.simpleCdr ? ['calls'] : null
  if (path === '/api/calls/filter-audit') return method==='POST' && identity?.provider==='voipmonitor' ? ['calls'] : null
  if (path === '/api/calls/batch-audit') return method==='POST' && !masked && identity?.provider==='voipmonitor'
    ? ['calls','details'] : null
  if (path === '/api/calls/batch-format') return !masked && method==='GET' ? ['calls','details','wav'] : null
  if (path === '/api/native-audit-calls') return method==='GET' && !restricted && !masked && identity?.provider==='voipmonitor'
    ? ['audit','users','groups','calls','details'] : null
  if (path === '/api/native-audit') return method==='GET' && !restricted && !masked && identity?.provider==='voipmonitor'
    ? ['audit','users','groups'] : null
  if (path === '/api/native-access') return !restricted && !masked && (method==='GET' || method==='PUT')
    ? ['users','groups'] : null
  if (path === '/api/preferences') return method==='GET' || method==='PUT' ? [] : null
  // This route verifies its own token and password, even with an active session.
  if (path === '/api/shared-call') return method==='POST' ? [] : null
  if (identity?.nativeActions?.simpleCdr && (path==='/api/calls/templates' || path==='/api/calls/chart-panel')) return null
  if (path === '/api/calls/templates' || path === '/api/charts/templates')
    return method === 'GET' || method === 'PUT' ? [path === '/api/calls/templates' ? 'calls' : 'charts'] : null
  if (path === '/api/ss7/pcap') return method==='GET' && !restricted && !masked ? ['ss7','pcap'] : null
  if (path === '/api/ss7') return method==='GET' && !restricted && !masked ? ['ss7'] : null
  if (path === '/api/calls/delete') return method==='POST' && !restricted && !masked ? ['calls','details','deleteCdr'] : null
  if (path === '/api/native-billing') return identity?.provider==='voipmonitor' && !restricted && !masked &&
    !identity.restricted && !identity.numberMask && (method==='GET'||method==='POST') ? ['billing','calls','users','groups'] : null
  if (path === '/api/shares') return method === 'POST' && !restricted && !masked ? ['calls','details','sip','share'] : null
  if (masked && path.startsWith('/api/messages/')) return null
  if (path === '/api/messages' && 'headerRule' in query) return masked ? null : ['messages','directories']
  if (masked && path.startsWith('/api/registrations/')) {
    if (path !== '/api/registrations/details' || (query.tab !== undefined && query.tab !== 'overview' &&
        query.tab !== 'history' && query.tab !== 'failed' && query.tab !== 'calls')) return null
  }
  if (path === '/api/directories/geoip') return method === 'POST' && !restricted && !masked ? ['directories'] : null
  if (path === '/api/dashboard-registrations') return method === 'POST' ? ['dashboard', 'registrations'] : null
  if (path === '/api/dashboard-grid') return method === 'POST' ? ['dashboard'] : null
  if (path === '/api/calls/summary' && identity?.nativeActions?.hideCdrGroups) return null
  if (path === '/api/calls/chart-panel') return method === 'POST' ? ['calls', 'charts'] : null
  if (path === '/api/calls/concurrent') return method === 'POST' ? ['charts'] : null
  if (path === '/api/diagnostics') return method === 'GET' && !restricted && !masked ? ['sensors'] : null
  if (path === '/api/scheduler/reports' || path === '/api/scheduler/alerts' ||
      path === '/api/storage/reports' || path === '/api/storage/alerts') {
    if (method !== 'GET' || restricted || masked) return null
    return identity?.provider!=='voipmonitor' || identity.restricted || identity.numberMask ? null : ['users','groups']
  }
  if (path === '/api/directories/prefixes') return !restricted && !masked && method==='GET' ? ['directories'] : null
  const routes: Record<string, Permission[]> = {
    '/api/calls': ['calls'], '/api/calls/summary': ['calls'],
    '/api/calls/statistics': ['summary'], '/api/calls/charts': ['charts'],
    '/api/calls/dashboard': ['dashboard'], '/api/calls/network': ['network'],
    '/api/registrations': ['registrations'], '/api/registrations/pcap': ['registrations','pcap'],
    '/api/registrations/details': query.tab === 'calls' ? ['registrations','calls'] : ['registrations'],
    '/api/messages': ['messages'], '/api/messages/file': query.format === 'headers' ? ['messages'] : ['messages','pcap'],
    '/api/capture-sensors': ['sniffer'],
    '/api/capture': ['capture'],
    '/api/directories/headers': ['calls','details','directories'],
    '/api/sensors/status': ['sensors'], '/api/sensors': ['sensors'],
  }
  if (routes[path]) return routes[path]
  const action = /^\/api\/calls\/\d+\/([a-z-]+)$/.exec(path)?.[1]
  if (!action) return null
  // Simple CDR exposes the recording actions without opening the diagnostic record.
  if(identity?.nativeActions?.simpleCdr) return action==='audio' && method==='GET'
    ? ['calls',query.download==='1'?'wav':'play'] : null
  const required: Permission[] = ['calls', 'details']
  if (action === 'record' && query.report === '1') return [...required, 'export']
  if (['record','overview','history','history-stats','extra','map','legs','rtp','rtcp','rtcp-summary','quality'].includes(action))
    return required
  if (masked) return null
  if (action === 'fax') {
    if (method !== 'GET') return null
    if (identity?.provider==='voipmonitor') return canViewFax(identity) ? required : null
    return null
  }
  if (action === 'audio') return [...required, query.download === '1' ? 'wav' : 'play']
  if (action === 'dtmf-digits') return [...required, 'dtmf', 'dtmfDigits']
  if (action === 'sip' || action === 'pcap' || action === 'dtmf') return [...required, action]
  if (action === 'notes') return method==='GET' ? required : method==='POST' ? [...required,'writeNotes'] : null
  if (action === 'note-attachment') return method==='GET' && identity?.provider==='voipmonitor' && !identity.numberMask ? required : null
  return null
}

export function socketRight(message: string): Permission | null {
  if (message.startsWith('sniff ')) return 'sniffer'
  if (message === 'pcap') return 'pcap'
  if (message.startsWith('listen ')) return 'listen'
  if (message.startsWith('subscribe calls.')) return 'live'
  if (message === 'subscribe sensors.status') return 'sensors'
  if (message === 'subscribe cdr.history') return 'calls'
  if (message === 'subscribe registrations.active') return 'registrations'
  if (message === 'subscribe messages.history') return 'messages'
  return null
}

export function usesDtmf(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some(usesDtmf)
  return ['dtmfMin','dtmfMax','dtmfSequence'].some(k => k in value)
}
