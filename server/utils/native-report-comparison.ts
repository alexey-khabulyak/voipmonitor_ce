import { createError } from 'h3'
import { sql, type Transaction } from 'kysely'
import type { Schema } from './db.ts'
import { comparisonChanges, comparisonFields, comparisonKeys, comparisonMetrics,
  type ComparisonEditor, type ComparisonValues, type ComparisonPolicy } from '../../shared/nativeReportComparison.ts'

// Keep original value slices. Parsing and re-encoding a complete GUI definition
// would round large integers in opaque filters and lose per-series options.
function members(text:string) {
  const values=JSON.parse(text)
  if (!values || typeof values!=='object' || Array.isArray(values)) throw Error('Expected object')
  const parts=new Map<string,string>()
  let depth=0, quoted=false, start=0, key:string|undefined
  for (let i=0;i<text.length;i++) {
    const ch=text[i]
    if (quoted) {
      if (ch==='\\') i++
      else if (ch==='"') quoted=false
      continue
    }
    if (ch==='"') quoted=true
    else if (ch==='{' || ch==='[') {
      if (++depth===1) start=i+1
    } else if (depth===1 && ch===':') {
      key=JSON.parse(text.slice(start,i))
      start=i+1
    } else if (depth===1 && (ch===',' || ch==='}')) {
      if (key!==undefined) {
        if (parts.has(key)) throw Error('Duplicate key')
        parts.set(key,text.slice(start,i).trim())
      }
      key=undefined
      start=i+1
      if (ch==='}') depth--
    } else if (ch==='}' || ch===']') depth--
  }
  return parts
}

function encode(parts:Map<string,string>) {
  return '{'+Array.from(parts,([key,value])=>JSON.stringify(key)+':'+value).join(',')+'}'
}

export function comparisonEditor(text:string|null, policy:ComparisonPolicy, metrics:string[]):ComparisonEditor|undefined {
  if (!text) return
  try {
    const parts=members(text)
    const fields:ComparisonEditor['fields']=[]
    const values:ComparisonValues={}
    for (const key of comparisonKeys) {
      if (key==='ip_side' && !policy.destination) continue
      const raw=parts.get(key)
      if (!raw) continue
      let value=JSON.parse(raw)
      if (key==='columns') {
        if (typeof value==='string') value=value ? value.split(',') : []
        else {
          try { value=Array.from(members(raw).keys()) } catch { continue }
        }
        if (!value.every((k:string)=>metrics.includes(k))) continue
      }
      if (key==='sort_by' && value!==null && !values.columns?.includes(value)) continue
      const parsed=comparisonFields.shape[key].safeParse(value)
      if (!parsed.success) continue
      Object.assign(values,{[key]:parsed.data})
      if (policy.writable) fields.push(key)
    }
    return {values,fields,metrics,destination:policy.destination}
  } catch { return }
}

export function editComparison(text:string|null, editor:ComparisonEditor|undefined, patch:ComparisonValues) {
  if (!text || !editor || Object.keys(patch).some(k=>!editor.fields.includes(k as keyof ComparisonValues)))
    throw createError({statusCode:403})
  const next={...editor.values,...patch}
  const keys=comparisonKeys.filter(key=>Object.hasOwn(patch,key))
  const changes=comparisonChanges(editor.values,next)
  if (keys.some(key=>!Object.hasOwn(changes,key)) || patch.columns?.some(k=>!editor.metrics.includes(k)) ||
      (next.sort_by && !next.columns?.includes(next.sort_by))) throw createError({statusCode:400})
  const parts=members(text)
  for (const key of keys) {
    if (key==='columns' && patch.columns) {
      const current=parts.get(key)!
      if (current.startsWith('"')) parts.set(key,JSON.stringify(patch.columns.join(',')))
      else {
        const options=members(current)
        parts.set(key,encode(new Map(patch.columns.map(k=>[k,options.get(k) ?? '{}']))))
      }
    } else parts.set(key,JSON.stringify(patch[key]))
  }
  const updated=encode(parts)
  if (Buffer.byteLength(updated)>65535) throw createError({statusCode:400})
  return updated
}

export async function trendMetrics(db:Transaction<Schema>, rtp:boolean) {
  const {rows}=await sql<{source:string,col:string}>`select table_name as source,column_name as col
    from information_schema.columns where table_schema=database() and find_in_set('select',privileges)
      and (table_name='cdr_stat_values' or (table_name='billing' and column_name='id'))`.execute(db)
  const columns=new Set(rows.filter(r=>r.source==='cdr_stat_values').map(r=>r.col))
  const billing=rows.some(r=>r.source==='billing') && (await sql`select id from billing limit 1`.execute(db)).rows.length>0
  return comparisonMetrics.filter(key=>{
    if (key.startsWith('price_') && !billing) return false
    if (!rtp && /^(mos|packet_loss|jitter|delay)_/.test(key)) return false
    if (key==='count_lsr_5_6') return columns.has('count_lsr_5') && columns.has('count_lsr_6')
    return columns.has(key)
  })
}
