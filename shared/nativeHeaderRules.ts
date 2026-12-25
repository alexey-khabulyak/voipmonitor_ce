import { z } from 'zod'

export const headerSources=['cdr','message'] as const
export type HeaderSource=typeof headerSources[number]
export const headerLimit=20
export const headerLevels=5
export const headerRows=z.array(z.strictObject({
  level:z.int().min(0).max(headerLevels),
  key:z.string().max(64).regex(/^custom_header_(?:_[A-Za-z0-9_-]+|[1-9]\d{0,3}_(?:[1-9]|10))$/),
  pattern:z.string().max(255).regex(/^[\x20-\x5b\x5d-\x7e]+$/).refine(v=>!!v.trim()),
})).max(headerLimit).refine(rows=>rows.every((r,i)=>i===0?r.level===0:r.level<=rows[i-1]!.level+1))
export type HeaderRow=z.infer<typeof headerRows>[number]
export type HeaderField={key:string,name:string,id:number,field:string}
export type HeaderCatalog=Record<HeaderSource,HeaderField[]>
export const headerChanges=z.strictObject({cdr:headerRows.optional(),message:headerRows.optional()})
export type HeaderChanges=z.infer<typeof headerChanges>

// The GUI stores one [logic_level, "column:pattern"] JSON tuple per line.
export function encodeHeaders(rows:HeaderRow[]) {
  return rows.map(({level,key,pattern})=>JSON.stringify([level,key+':'+pattern])).join('\n')
}

export function headerFormula<T>(rows:HeaderRow[],term:(row:HeaderRow)=>T,join:(items:T[],op:'and'|'or')=>T) {
  if(!rows.length) throw Error('Empty header formula')
  let index=0
  function group(level:number):T {
    const alternatives:T[]=[]
    while(index<rows.length && rows[index]!.level===level) {
      const row=rows[index++]!
      const a=term(row)
      alternatives.push(index<rows.length && rows[index]!.level>level ? join([a,group(level+1)],'and') : a)
    }
    return alternatives.length===1 ? alternatives[0]! : join(alternatives,'or')
  }
  const value=group(0)
  if(index!==rows.length) throw Error('Invalid header levels')
  return value
}

export function parseHeaders(text:unknown,fields:HeaderField[]):HeaderRow[]|null {
  if(text===null || text==='') return []
  if(typeof text!=='string' || text.length>16384) return null
  const lines=text.split(/\r?\n/)
  if(lines.length>headerLimit) return null
  const rows=[]
  for(const line of lines) {
    let pair
    try { pair=JSON.parse(line) } catch { return null }
    if(!Array.isArray(pair) || pair.length!==2 || typeof pair[1]!=='string') return null
    const split=pair[1].indexOf(':')
    const key=pair[1].slice(0,split)
    if(split<=0 || !fields.some(field=>field.key===key)) return null
    rows.push({level:pair[0],key,pattern:pair[1].slice(split+1)})
  }
  const parsed=headerRows.safeParse(rows)
  return parsed.success?parsed.data:null
}
