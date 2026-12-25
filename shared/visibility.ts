import { z } from 'zod'
import type { HeaderRow } from './nativeHeaderRules.ts'

export function scopeList(input: string) {
  return input.trim() ? input.split(',').map(s => s.trim()) : []
}

// GUI 2026.9.2 splits the lists typed into its user form on new lines, commas, spaces and semicolons
// and ignores empty items. A tab is not a separator there, so it stays an invalid character here.
export function stockEntries(input: string) {
  return input.split(/[ \r\n,;]+/).filter(Boolean)
}

// Check the original text before scopeList or a schema can trim a malformed
// restriction to an empty (unrestricted) one. Only the empty string clears it.
export const stockListText = z.string().max(1024)
  .regex(/^[\x20-\x7e\r\n]*$/)
  .refine(value=>value==='' || stockEntries(value).length>0)

export function validVlanId(value:unknown) {
  return (typeof value==='number' || typeof value==='string') && /^(-1|0|[1-9]\d{0,3})$/.test(String(value)) && Number(value)<=4094
}

function list(valid: (entry: string) => boolean,limit=20) {
  return z.string().trim().max(1024).refine(input => {
    const entries = scopeList(input)
    return entries.length <= limit && entries.every(valid)
  })
}

const ip = z.ipv4()
const network = z.cidrv4()
const domain = z.hostname()
function validDomain(value: string) {
  return /^[a-zA-Z0-9.-]+$/.test(value) && !value.endsWith('.') &&
    (/^[0-9.]+$/.test(value) ? ip.safeParse(value).success : domain.safeParse(value).success)
}
// Strongest first. Older directory entries have no mask.
export const numberMasks = ['hidden', 'last2', 'last4'] as const
export type NumberMask = typeof numberMasks[number]
export function strictestMask(...rules: (Visibility | undefined)[]) {
  return numberMasks.find(mode => rules.some(rule => rule?.numberMask === mode))
}

export const visibilitySchema = z.strictObject({
  numberMask: z.enum(numberMasks).optional(),
  sensors: list(s => /^[1-9]\d{0,9}$/.test(s) && Number(s) <= 4294967295),
  ips: list(s => ip.safeParse(s).success || network.safeParse(s).success),
  numbers: list(s => /^\+?[0-9*#-]{1,40}%?$/.test(s)),
  domains: list(validDomain).optional(),
  combine: z.enum(['all','any']),
  proxy: z.boolean(),
})
// The native Restrictions form has multiline fields. Keep its limits and
// LIKE syntax separate from the legacy WebUI account editor.
// The stock GUI compares numbers and domains with LIKE: % is any run of characters, _ is one character,
// and a lone % shows every call. A domain mask needs at least one literal character here.
const nativeDomain=(s:string)=>/[%_]/.test(s) ? /^[a-zA-Z0-9.%_-]{1,255}$/.test(s) && /[^%_]/.test(s) : validDomain(s)
export const nativeVisibilitySchema=visibilitySchema.extend({
  ips:list(s=>ip.safeParse(s).success || network.safeParse(s).success,512),
  domains:list(nativeDomain,512).optional(),
  numbers:list(s=>/^[a-zA-Z0-9+*#%.@_~-]{1,255}$/.test(s),512),
})
// Preserve the GUI's original separators on save. Validate and match the
// same list on sign-in, without turning a malformed value into an empty rule.
export const nativeLoginIps = stockListText
  .transform(stockEntries)
  // A login list is checked in memory. It does not expand the CDR SQL predicate.
  .refine(entries=>entries.every(s=>ip.safeParse(s).success || network.safeParse(s).success))
  .transform(entries=>entries.join(','))

// Only the native session can supply these restrictions.
export type Visibility = z.infer<typeof visibilitySchema> & {
  connectedOnly?:true, vlans?:number[], cdrHeaders?:HeaderRow[], messageHeaders?:HeaderRow[]
}

export function hasRestrictions(rule?: Visibility): rule is Visibility {
  return !!(rule?.connectedOnly || rule?.vlans?.length || rule?.cdrHeaders?.length || rule?.messageHeaders?.length ||
    rule?.numberMask || rule?.sensors.trim() || rule?.ips.trim() || rule?.numbers.trim() || rule?.domains?.trim())
}
