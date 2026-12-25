import { z } from 'zod'
import { checkRanges, searchFields, type CdrSearch } from './cdrSearch.ts'

export const templateStorageKey = 'voipmonitor.cdr.templates.v1'
export const maxGroups = 8
export const periodHours = z.literal([1, 24, 168, 720])
export const instant = z.iso.datetime({ precision: 0 }).refine(v => Number(v.slice(0, 4)) >= 1000)
export const subscriber = z.string().trim().max(40).regex(/^[+0-9*#-]*$/)
export const sipClassFilter = z.enum(['all','2','3','4','5','6'])

export function validPeriod({from, to, hours}: { from?: string, to?: string, hours?: number }) {
  return (!from && !to) || (hours == null && !!from && !!to && from < to)
}

// Validate the raw strings on read. Only the server uses the transformed
// output (e.g. MOS in tenths), so editing a template never scales a value twice.
export const templateFilter = searchFields.omit({ dtmfSequence: true }).extend({
  number: subscriber, sip: sipClassFilter,
  hours: periodHours.optional(), from: instant.optional(), to: instant.optional(),
}).strict().superRefine(checkRanges).refine(v => validPeriod(v) && !!(v.hours || v.from))

export const templateGroups = z.array(templateFilter).min(1).max(maxGroups)
export type TemplateGroup = z.output<typeof templateFilter>
export type Period = { hours: number, from?: never, to?: never } | { from: string, to: string, hours?: never }
export type ReportFilters = { period: Period, number: string, sip: z.infer<typeof sipClassFilter> }

export function reportRange(period: Period, now = Date.now()) {
  if (period.hours == null) return { from: period.from, to: period.to }
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19) + 'Z'
  return { from: iso(now + 1000 - period.hours * 3600000), to: iso(now + 1000) }
}
export type TemplateValues = Period & Omit<CdrSearch, 'dtmfSequence'> & { number: string, sip: string }
export type CdrTemplate = { name: string, values: TemplateValues }

export const templateName = z.string().trim().min(1).max(64).regex(/^[^\p{Cc}]+$/u)
export function sameName(a: string, b: string) {
  return a.trim().toLowerCase() === b.trim().toLowerCase()
}

export function readTemplates(raw: string | null) {
  const items: CdrTemplate[] = []
  let invalid = 0
  if (raw === null) return { items, invalid }
  let list: unknown
  try { list = JSON.parse(raw) } catch { return { items, invalid: 1 } }
  if (!Array.isArray(list)) return { items, invalid: 1 }
  for (const entry of list) {
    const name = templateName.safeParse(entry?.name)
    if (!name.success || items.some(t => sameName(t.name, name.data)) || !templateFilter.safeParse(entry?.values).success) {
      invalid++
      continue
    }
    items.push({ name: name.data, values: entry.values })
  }
  return { items, invalid }
}

export function serializeTemplates(items: CdrTemplate[]) {
  // Reject the whole write if a secret, unknown field or invalid value slipped in.
  const text = JSON.stringify(items.map(({ name, values }) => ({ name, values })))
  if (readTemplates(text).invalid) throw new Error('Invalid template')
  return text
}
