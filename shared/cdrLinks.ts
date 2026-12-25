import { validCallDate } from './callDate.ts'
import { z } from 'zod'
import { cdrFields, pageSizes, type CdrField } from './cdr.ts'
import type { PhonePrefix } from './phonePrefixes.ts'
import { searchFields, checkRanges, type CdrSearch } from './cdrSearch.ts'
import { instant, periodHours, sipClassFilter, subscriber, templateGroups, validPeriod,
  type Period, type TemplateValues } from './cdrTemplates.ts'

export type JournalPeriod = Period | { from:string, to?:never, hours?:never }
export type JournalQuery = JournalPeriod & CdrSearch & {
  timeField?: 'callend'
  number: string, sip: string, sort: CdrField, dir: 'asc' | 'desc', size: number, page: number
}
export type CallKey = { ID: string, calldate: string }
export const defaultQuery: JournalQuery = {
  hours: 24, number: '', sip: 'all', page: 1, size: 25, sort: 'calldate', dir: 'desc',
}

// The native GUI leaves the upper bound open. Resolve it for each request,
// keeping the same cutoff for the visible rows, charts, downloads and summaries.
export function journalCutoff(period:JournalPeriod, now=Date.now()) {
  return period.from && !period.to ? new Date(now+1000).toISOString().slice(0,19)+'Z' : period.to
}

export function initialJournalQuery(start?:string):JournalQuery {
  const {hours,...base}=defaultQuery
  return start ? {...base,from:start} : {...defaultQuery}
}

// Preserve input strings (including scaled RTP metrics) across the round trip.
// Only validation uses the transformed schema output.
const filters = searchFields.omit({ dtmfSequence: true }).extend({
  timeField: z.literal('callend').optional(),
  from: instant.optional(), to: instant.optional(), hours: periodHours.or(z.literal(-1)).optional(),
  number: subscriber, sip: sipClassFilter, sort: z.enum(cdrFields), dir: z.enum(['asc','desc']),
  size: z.literal(pageSizes), page: z.int().min(1).max(10000),
}).strict().superRefine(checkRanges).refine(v =>
  (!!v.from && !v.to && v.hours==null && !v.timeField) ||
  (validPeriod(v) && !!(v.hours || v.from) && (!v.timeField || !!v.from)))
const view = z.strictObject({
  query: filters, groups: templateGroups.optional(), omitted: z.literal(true).optional(),
}).refine(v => (v.query.hours === -1) === !!v.groups)

type View = { query: JournalQuery, groups?: TemplateValues[], omitted?: true }
export type JournalLink = View & { call?: CallKey, viewHash: string }

function encode(text: string) {
  const bytes = new TextEncoder().encode(text)
  let raw = ''
  for (const byte of bytes) raw += String.fromCharCode(byte)
  return btoa(raw).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function viewFragment(input: JournalQuery, groups: TemplateValues[], omitted = false, explicitPeriod = false) {
  const { dtmfSequence, ...query } = input
  if (!explicitPeriod && !dtmfSequence && !omitted && !groups.length && Object.keys(query).length === Object.keys(defaultQuery).length
    && Object.entries(defaultQuery).every(([k, v]) => query[k as keyof typeof query] === v)) return ''
  const payload: View = { query }
  if (groups.length) payload.groups = groups.map(group => {
    const { dtmfSequence: _sensitive, ...values } = group as TemplateValues & CdrSearch
    return values
  })
  if (dtmfSequence || omitted) payload.omitted = true
  return '#v1-' + encode(JSON.stringify(payload))
}

export function prefixFragment({prefix,domain}:PhonePrefix, side:'a'|'b') {
  const mask = prefix+'%'
  const fields = side==='a' ? {callerRule:mask} : {calledRule:mask}
  const query = {...defaultQuery,...fields}
  if (!domain) return viewFragment(query,[])
  const key = side==='a' ? 'domainARule' : 'domainBRule'
  // The directory treats a fully qualified name with a terminal dot as the same host.
  const variants = [domain,domain+'.']
  const rule = variants.join(',')
  if (rule.length<=255) return viewFragment({...query,[key]:rule},[])
  // Each individual rule must fit the CDR field even for a 253-character host.
  return viewFragment({...query,hours:-1,from:undefined,to:undefined},
    variants.map(value=>({hours:24,sip:'all',number:'',[key]:value})))
}

// A DATETIME(6) UI store may return .120000 for a sensor's .120.
// Only comparisons use this key. Keep original precision in URLs and queries.
export function callIdentity(call: CallKey) {
  const [whole, fraction = ''] = call.calldate.split('.')
  return call.ID + '/' + whole + '.' + fraction.padEnd(6, '0')
}

export function markerFragments(rows: CallKey[], stored: CallKey[]) {
  const keys = new Set(stored.map(callIdentity))
  return rows.filter(row => keys.has(callIdentity(row))).map(row => callFragment(row))
}

export function callFragment(call: CallKey, viewHash = '') {
  return '#cdr-' + call.ID + '-' + call.calldate.replace(/[- :]/g, '') + (viewHash ? '-' + viewHash.slice(1) : '')
}

export function parseJournalLink(hash: string): JournalLink | null {
  let call: CallKey | undefined
  let viewHash = hash
  if (hash.startsWith('#cdr-')) {
    const match = /^#cdr-([1-9]\d{0,19})-(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d(?:\.\d{1,6})?)(?:-(v1-[\w-]+))?$/.exec(hash)
    if (!match) return null
    const [, ID, year, month, day, h, m, s, suffix] = match
    const calldate = `${year}-${month}-${day} ${h}:${m}:${s}`
    if (!ID || (ID.length === 20 && ID > '18446744073709551615') ||
        !validCallDate(calldate)) return null
    call = { ID, calldate }
    viewHash = suffix ? '#' + suffix : ''
  }
  if (!viewHash) return { call, viewHash, query: { ...defaultQuery } }
  if (viewHash.length > 524288 || !/^#v1-[\w-]+$/.test(viewHash)) return null
  try {
    const raw = atob(viewHash.slice(4).replaceAll('-', '+').replaceAll('_', '/'))
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(raw, ch => ch.charCodeAt(0)))
    const data: unknown = JSON.parse(text)
    if (!view.safeParse(data).success) return null
    return { ...data as View, viewHash, call }
  } catch { return null }
}
