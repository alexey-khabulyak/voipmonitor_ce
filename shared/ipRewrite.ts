import { z } from 'zod'
import { dotted, ipNumber, rangeLookup } from './ipRanges.ts'

const ip = z.ipv4()
const mask = z.int().min(0).max(32)
const block = (prefix:number) => 2 ** (32-prefix)
export const rewriteLimit = 200
export const rewriteData = z.strictObject({
  source:ip, sourcePrefix:mask, target:ip, targetPrefix:mask,
  note:z.string().trim().max(255).regex(/^[^\p{Cc}]*$/u).default(''),
}).refine(r => ipNumber(r.source)%block(r.sourcePrefix)===0 && ipNumber(r.target)%block(r.targetPrefix)===0)
  .refine(r => r.source!==r.target || r.sourcePrefix<r.targetPrefix)
const id = z.uuid()
const revision = z.int().positive()
export const rewriteChange = z.strictObject({ revision,id:id.optional(),data:rewriteData.nullable() })
  .refine(v => !!v.data || !!v.id)
export const rewriteList = z.strictObject({
  revision, rows:z.array(rewriteData.safeExtend({id})).max(rewriteLimit),
}).refine(v => new Set(v.rows.map(r=>r.id)).size===v.rows.length &&
  new Set(v.rows.map(r=>r.source+'/'+r.sourcePrefix)).size===v.rows.length)
export const exportIpPolicy = z.literal('hide')
export type RewriteList = z.infer<typeof rewriteList>
export type RewriteRule = z.infer<typeof rewriteData>
export type ExportIpPolicy = z.infer<typeof exportIpPolicy>

// Compile one snapshot per export. Only the longest source prefix applies.
// Copy the host bits that fit in both networks, never rewrite the result again.
export function ipRanges(rows:RewriteRule[]) {
  return rows.map(r=>{
    const size = block(r.sourcePrefix)
    return {size,source:ipNumber(r.source),base:ipNumber(r.target),span:Math.min(size,block(r.targetPrefix))}
  }).sort((a,b)=>a.size-b.size)
}

export function ipRewriter(rows:RewriteRule[]) {
  const lookup = rangeLookup(ipRanges(rows))
  return (address:string|null) => {
    if (!address || !rows.length || !ip.safeParse(address).success) return ''
    const result = lookup(ipNumber(address))
    return result === undefined ? '' : dotted(result)
  }
}
