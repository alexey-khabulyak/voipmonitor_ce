import { z } from 'zod'
import { timePeriod } from './timePeriods.ts'

export const directoryFields = {
  callerGroup:'number', calledGroup:'number', sourceGroup:'ip', destinationGroup:'ip',
  callerDomainGroup:'domain', calledDomainGroup:'domain',
  uaAGroup:'ua', uaBGroup:'ua',
  timePeriod:'period',
} as const
export type DirectoryField = keyof typeof directoryFields
export const directoryKeys = Object.keys(directoryFields) as DirectoryField[]
export const directoryKind = z.enum(['ip','number','domain','ua','period'])
export type DirectoryKind = z.infer<typeof directoryKind>

export function groupSource(identity?: { provider?: string, grants: readonly string[], numberMask?: unknown,
  nativeActions?: { simpleCdr?: boolean } } | null): 'native' | null {
  if (!identity) return null
  if (identity.provider === 'voipmonitor')
    return identity.grants.includes('calls') && !identity.nativeActions?.simpleCdr && !identity.numberMask ? 'native' : null
  return null
}

const ipv4 = z.ipv4()
const cidr = z.cidrv4()
const hostname = z.hostname()
export function domainKey(value:string) {
  return value.toLowerCase().replace(/\.$/,'')
}

export function validMember(kind:DirectoryKind, entry:string) {
  if (kind === 'period') return false
  if (kind === 'ua') return entry.length <= 512 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(entry) && /[^%\s]/u.test(entry)
  if (kind === 'domain') {
    const host = domainKey(entry)
    if (!/^[a-zA-Z0-9.-]+$/.test(entry) || host.length > 253 || host.endsWith('.')) return false
    return /^[0-9.]+$/.test(host) ? ipv4.safeParse(host).success : hostname.safeParse(host).success
  }
  if (kind === 'number') return /^\+?[0-9*#-]{1,40}%?$/.test(entry) && /\d/.test(entry)
  if (ipv4.safeParse(entry).success) return true
  if (!cidr.safeParse(entry).success) return false
  const [ip,bits] = entry.split('/')
  const value = ip!.split('.').reduce((n,s) => n*256 + Number(s),0)
  return value % 2 ** (32 - Number(bits)) === 0
}

export const directoryName = z.string().trim().min(1).max(64).regex(/^[^\p{Cc}]+$/u)
function memberKey(kind:DirectoryKind, value:string) {
  if (kind === 'domain') return domainKey(value)
  if (kind === 'ua') return value.toLowerCase().replace(/%+/g,'%')
  return value.replace(/\/32$/,'')
}

export const directoryData = z.strictObject({
  kind:directoryKind, name:directoryName,
  note:z.string().trim().max(255).regex(/^[^\p{Cc}]*$/u).optional(),
  period:timePeriod.optional(),
  trunk:z.boolean().optional(), server:z.boolean().optional(),
  entries:z.array(z.string().trim().min(1).max(512)).max(100),
}).refine(row => row.kind==='period' ? !!row.period && !row.entries.length : !row.period && !!row.entries.length)
  .refine(row => row.kind==='ip' || (row.trunk===undefined && row.server===undefined))
  .refine(row => row.kind==='ua' || row.kind==='period' || (row.note===undefined && row.entries.every(e=>e.length<=254)))
  .refine(row => row.entries.every(entry => validMember(row.kind,entry)))
  .refine(row => new Set(row.entries.map(e => memberKey(row.kind,e))).size === row.entries.length)
const revision = z.int().positive()
export const directoryChange = z.strictObject({
  revision, id:z.uuid().optional(), data:directoryData.nullable(),
}).refine(change => !!change.data || !!change.id)
export const directoryList = z.strictObject({
  revision, rows:z.array(directoryData.safeExtend({ id:z.uuid() })).max(200),
}).refine(list => new Set(list.rows.map(row => row.id)).size === list.rows.length &&
  new Set(list.rows.map(row => row.kind + ':' + row.name.toLowerCase())).size === list.rows.length)
export type DirectoryChange = z.infer<typeof directoryChange>
export type DirectoryList = z.infer<typeof directoryList>
export type DirectoryGroup = DirectoryList['rows'][number]
