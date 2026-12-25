import { ipNumber } from './ipRanges.ts'
import { z } from 'zod'

export const ruleKinds = ['ip','number','domain','header'] as const
export type RuleKind = typeof ruleKinds[number]
export const ruleLabels = { ip:'IP / CIDR', number:'Префикс номера', domain:'Домен', header:'Заголовок SIP' }
const flag = z.union([z.literal(0), z.literal(1)]).nullable()
const direction = z.int().min(0).max(2)
const base = {
  enabled:z.boolean(), sip:flag, rtp:z.union([flag,z.literal(2)]), wav:flag, skip:flag,
}
export { ipNumber } from './ipRanges.ts'
const network = z.string().refine(value => {
  const [ip, bits = '32', ...rest] = value.split('/')
  return !rest.length && z.ipv4().safeParse(ip).success && /^(?:[1-9]|[12]\d|3[0-2])$/.test(bits) &&
    ipNumber(ip!) % 2 ** (32 - Number(bits)) === 0
})
export const captureRule = z.discriminatedUnion('kind', [
  z.strictObject({ ...base, kind:z.literal('ip'), direction, value:network }),
  z.strictObject({ ...base, kind:z.literal('number'), direction, value:z.string().regex(/^\+?[0-9]{1,30}$/) }),
  z.strictObject({ ...base, kind:z.literal('domain'), direction, value:z.hostname().max(128) }),
  z.strictObject({ ...base, kind:z.literal('header'), header:z.string().regex(/^[A-Za-z][A-Za-z0-9-]{0,62}$/),
    value:z.string().min(1).max(128).regex(/^[ -~]+$/).refine(v => v.trim() === v),
    mode:z.enum(['strict','prefix']) }),
]).refine(r => [r.sip,r.rtp,r.wav,r.skip].some(v => v !== null))
export type CaptureRule = z.infer<typeof captureRule>
export const captureRules = z.array(captureRule).max(100).refine(rows => {
  const keys = new Set<string>()
  for (const r of rows) {
    if (!r.enabled) continue
    const key = r.kind === 'header' ? r.header.toLowerCase() + ':' + r.value :
      r.kind === 'ip' ? r.value.replace(/\/32$/, '') : r.value
    const id = r.kind + ':' + key
    if (keys.has(id)) return false
    keys.add(id)
  }
  return true
})
const revision = z.int().nonnegative()
export const captureChange = z.discriminatedUnion('action', [
  z.strictObject({ action:z.literal('apply'), revision, rules:captureRules }),
  z.strictObject({ action:z.literal('undo'), revision }),
  z.strictObject({ action:z.literal('reload'), revision }),
])
export type CaptureChange = z.infer<typeof captureChange>
export const captureOptionsByColumn = ['sip','rtp','wav','skip'] as const
export type CaptureFeature = typeof captureOptionsByColumn[number] | 'direction'
export type CaptureFeatures = Partial<Record<RuleKind,CaptureFeature[]>>
export type CaptureState = {
  features:CaptureFeatures
  readOnly?:'unavailable'|'external'|'storage'|'noActions'
  revision:number, rules:CaptureRule[], previous:CaptureRule[] | null, pending:boolean
}

export const tables = {
  ip:'filter_ip', number:'filter_telnum', domain:'filter_domain', header:'filter_sip_header',
}

export function nativeRule(r:CaptureRule, id:number) {
  const base = { id, enabled:Number(r.enabled), sip:r.sip, rtp:r.rtp, wav:r.wav, skip:r.skip }
  switch (r.kind) {
    case 'ip': {
      const [address, bits] = r.value.split('/')
      return { ...base, direction:r.direction, ip:ipNumber(address!), mask:Number(bits ?? 32) }
    }
    case 'number': return { ...base, direction:r.direction, prefix:r.value, fixed_len:0 }
    case 'domain': return { ...base, direction:r.direction, domain:r.value }
    case 'header': return { ...base, header:r.header, content:r.value, content_type:r.mode }
  }
}
