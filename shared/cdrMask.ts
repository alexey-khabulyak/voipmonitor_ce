import type { CdrField } from './cdr.ts'

// Only filters on technical fields may reach MySQL in masked mode. In
// particular, no predicate may probe raw numbers, headers or free text.
const allowed = new Set([
  'hours','from','to','timeField','page','size','sort','dir','sip','cdrId','sensorId','sipCode','codeRule',
  'sourceIp','destinationIp','sourcePort','destinationPort','proxyIp','ipARule','ipBRule',
  'durationMin','durationMax','talkMin','talkMax','method','methodMin','methodMax','inviteMin','inviteMax',
  'onlyConnected','onlyCdrWithRtp','summarySip','summaryCodec','summaryIpA','summaryIpB','summaryGroupA','summaryGroupB',
])

export function maskedColumn(key: CdrField) {
  return key === 'price' || key === 'direction' || key === 'uaA' || key === 'uaB' || key === 'sipText'
}

export function directionRequested(masked: boolean, column: boolean, sort: CdrField) {
  return !masked && (column || sort === 'direction')
}

export function maskedSortAllowed(key: CdrField) {
  return key !== 'caller' && key !== 'called' && !maskedColumn(key)
}

export function maskedFiltersAllowed(filters: object, groups: readonly object[] = []) {
  return [filters, ...groups].every(group => Object.entries(group).every(([key, value]) => {
    if (value === undefined) return true
    if (key === 'number') return value === ''
    if (key === 'sort') return maskedSortAllowed(value)
    return allowed.has(key) || /^rtp[AB]/.test(key)
  }))
}
