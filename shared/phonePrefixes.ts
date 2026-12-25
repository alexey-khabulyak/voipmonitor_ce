import { z } from 'zod'
import { domainKey, validMember } from './directories.ts'

export const prefixLimit = 1000
export const prefixHeader = 'prefix,domain,name'
const digits = /^\+?\d{1,40}$/
const domain = z.string().trim().refine(value=>!value || validMember('domain',value)).transform(domainKey)
export const phonePrefix = z.strictObject({
  prefix:z.string().trim().regex(digits),
  domain,
  name:z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N}_][^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u),
})
export type PhonePrefix = z.infer<typeof phonePrefix>
export const prefixKey = (row:PhonePrefix) => row.prefix+(row.domain ? '@'+row.domain : '')
const unique = (rows:PhonePrefix[]) => new Set(rows.map(prefixKey)).size===rows.length
const revision = z.int().positive()
const id = z.uuid()
const additions = z.array(phonePrefix).min(1).max(prefixLimit).refine(unique)
export const prefixChange = z.union([
  z.strictObject({revision,id:id.optional(),data:phonePrefix.nullable()}).refine(row=>!!row.id || !!row.data),
  z.strictObject({revision,append:additions}),
])
export const prefixList = z.strictObject({
  revision,rows:z.array(phonePrefix.extend({id})).max(prefixLimit),
}).refine(list=>unique(list.rows) && new Set(list.rows.map(r=>r.id)).size===list.rows.length)
export type PrefixList = z.infer<typeof prefixList>

// Keep the plus and all zeroes. A domain-specific label wins only at the same prefix length.
export function buildPrefixLookup<T extends PhonePrefix>(rows:readonly T[]) {
  const index = new Map(rows.map(row=>[prefixKey(row),row]))
  return (number?:string|null,host?:string|null):T|undefined => {
    if (!number || !index.size || !/^\+?\d+$/.test(number)) return
    const suffix = host ? '@'+domainKey(host) : ''
    for (let n=Math.min(number.length,41);n>0;n--) {
      const prefix = number.slice(0,n)
      const row = (suffix ? index.get(prefix+suffix) : undefined) ?? index.get(prefix)
      if (row) return row
    }
  }
}

export function previewPrefix(input:string,lookup:ReturnType<typeof buildPrefixLookup>) {
  const [number,host,...extra] = input.trim().split('@')
  if (!number || !/^\+?\d+$/.test(number) || extra.length || (host!==undefined && !validMember('domain',host)))
    return {invalid:true}
  return {invalid:false,match:lookup(number,host)}
}

export function exportPrefixes(rows:readonly PhonePrefix[]) {
  return '\uFEFF'+[prefixHeader,...rows.map(row=>
    [row.prefix,row.domain,'"'+row.name.replaceAll('"','""')+'"'].join(','))].join('\r\n')+'\r\n'
}

export function importPrefixes(csv:string) {
  const [header,...lines] = csv.trim().split(/\r?\n/)
  if (header!==prefixHeader || !lines.length || lines.length>prefixLimit) throw new Error('Bad prefix CSV')
  return additions.parse(lines.map(line=>{
    const cells = /^(?:"([^"]*)"|([^,"]*)),(?:"([^"]*)"|([^,"]*)),(?:"((?:[^"]|"")*)"|([^,"]*))$/.exec(line)
    if (!cells) throw new Error('Invalid prefix row')
    return {prefix:cells[1]??cells[2],domain:cells[3]??cells[4],name:cells[5]?.replaceAll('""','"')??cells[6]}
  }))
}
