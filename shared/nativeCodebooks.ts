import { z } from 'zod'
import { validMember } from './directories.ts'
import { parseRules } from './cdrRules.ts'

export const codebookKind = z.enum(['ip','number','domain','ua'])
export type CodebookKind = z.infer<typeof codebookKind>
export const codebookQuery = z.strictObject({kind:codebookKind})

// The same parser drives the editor and every CDR query. Preserve the original
// text in MySQL even when the query needs a normalized prefix.
export function codebookEntries(kind:CodebookKind, members:string) {
  if (!members || members.length>1024) return null
  const tokens = members.trim().split(/,|\r?\n/).map(x => x.trim())
  const entries: string[] = []
  for (const token of tokens) {
    if (kind === 'ip') {
      if (!validMember('ip', token)) return null
      entries.push(token)
    } else if (kind === 'ua') {
      if (!validMember('ua', token) || token.startsWith('!') || !parseRules(token)) return null
      entries.push(token)
    } else if (kind === 'domain') {
      if (!/^(?:%\.)?[a-zA-Z0-9.-]{1,253}$/.test(token)) return null
      entries.push(token)
    } else if (/^\+?[0-9*#-]{1,40}%?$/.test(token) && /\d/.test(token)) {
      // A bare number is a prefix in the original CDR group selector.
      entries.push(token.endsWith('%') ? token : token + '%')
    } else if (token.startsWith('R(') && parseRules(token)?.[0]?.regex) {
      entries.push(token)
    } else return null
  }
  return entries
}

const text = z.string().regex(/^[^<>&\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f\ud800-\udfff]*$/)
const common = {
  name: text.trim().min(1).max(255).refine(name=>!/[\r\n]/.test(name)),
  members: text.trim().min(1).max(1024),
  note: text.max(2048),
}
export const codebookData = z.discriminatedUnion('kind',[
  z.strictObject({...common,kind:z.literal('ip'),server:z.boolean(),trunk:z.boolean(),sipHistory:z.boolean()}),
  z.strictObject({...common,kind:z.literal('domain'),side:z.literal([0,1,2])}),
  z.strictObject({...common,kind:z.literal('number')}),
  z.strictObject({...common,kind:z.literal('ua')}),
]).refine(data=>!!codebookEntries(data.kind,data.members))
export const codebookChange = z.strictObject({
  id:z.int().positive().max(2147483647).optional(),
  revision:z.string().regex(/^[a-f0-9]{64}$/),
  data:codebookData,
})
export const codebookDelete=z.strictObject({
  action:z.literal('delete'),
  revision:codebookChange.shape.revision,
  id:z.int().positive().max(2147483647),
})
export type CodebookDelete=z.infer<typeof codebookDelete>
export type CodebookChange = z.infer<typeof codebookChange>
export type CodebookEntry = {id:number,name:string,members:string,note:string,side:0|1|2,
  server:boolean,trunk:boolean,sipHistory:boolean,supported:boolean}
export type CodebookPage = {
  kind:CodebookKind, rows:CodebookEntry[], revision:string,
  rights:{create:boolean,edit:boolean,delete:boolean}, latin1:string[]
}

export function codebookFits(data:CodebookChange['data'], latin1:string[]) {
  return (['name','members','note'] as const).every(field=>!latin1.includes(field) || !/[^\x00-\xff]/.test(data[field]))
}
