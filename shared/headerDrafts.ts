import { z } from 'zod'
import { customLabel, isFixedHeader } from './cdrHeaders.ts'

export const draftLimit = 10
export const methods = ['', 'INVITE', 'ACK', 'BYE', 'CANCEL', 'INFO', 'PRACK', 'REFER', 'UPDATE'] as const
const boundary = z.string().max(48).regex(/^[ -~]*$/)
export const draftFields = z.strictObject({
  header: z.string().trim().refine(value => isFixedHeader(value) && value.toLowerCase() !== customLabel.toLowerCase()),
  name: z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._()/-]*$/u),
  direction: z.enum(['both','request','response']),
  method: z.enum(methods),
  code: z.string().regex(/^(?:[1-6]\d{2})?$/),
  occurrence: z.enum(['first','last','nth']),
  nth: z.int().min(1).max(100).nullable(),
  left: boundary, right: boundary,
}).refine(r => (!r.code || r.direction === 'response') && (r.occurrence === 'nth') === (r.nth !== null))
export type HeaderDraft = z.infer<typeof draftFields>
const id = z.uuid()
const revision = z.int().positive()
export const draftChange = z.strictObject({ revision, id: id.optional(), data: draftFields.nullable() })
  .refine(r => r.data !== null || !!r.id)
export const draftList = z.strictObject({
  revision, rows: z.array(draftFields.safeExtend({ id })).max(draftLimit),
}).refine(({ rows }) => new Set(rows.map(r => r.id)).size === rows.length &&
  new Set(rows.map(r => r.header.toLowerCase())).size === rows.length)
export type HeaderDraftList = z.infer<typeof draftList>

// Browser-only preview. Input is a sequence of header blocks in capture order,
// with one value per SIP message. Stop at the body, even if it looks like a header.
export function previewHeader(rule: HeaderDraft, sample: string) {
  const values: string[] = []
  const blocks = sample.replace(/\r\n/g,'\n').split(/\n[ \t]*\n+/)
  for (const block of blocks) {
    const [start, ...lines] = block.split('\n')
    const response = /^SIP\/2\.0\s+([1-6]\d\d)(?:\s|$)/i.exec(start!)?.[1]
    const request = /^([a-z]+)\s+\S+\s+SIP\/2\.0\s*$/i.exec(start!)?.[1]
    if (!response && !request) continue
    if (rule.direction === 'response' && !response || rule.direction === 'request' && !request) continue
    if (rule.code && rule.code !== response) continue
    const cseq = lines.find(s => /^CSeq\s*:/i.test(s))?.match(/^CSeq\s*:\s*\d+\s+([a-z]+)/i)?.[1]
    if (rule.method && rule.method !== (cseq || request)?.toUpperCase()) continue
    const line = lines.find(s => s.split(':',1)[0]?.trimEnd().toLowerCase() === rule.header.toLowerCase() && s.includes(':'))
    if (!line) continue
    let value = line.slice(line.indexOf(':') + 1).trim()
    const left = value.toLowerCase().indexOf(rule.left.toLowerCase())
    if (left < 0) continue
    value = value.slice(left + rule.left.length)
    if (rule.right) {
      const right = value.toLowerCase().indexOf(rule.right.toLowerCase())
      if (right < 0) continue
      value = value.slice(0,right)
    }
    if (value) values.push(value)
  }
  return { count: values.length, value: values[rule.occurrence === 'last' ? values.length-1 : (rule.nth ?? 1)-1] }
}
