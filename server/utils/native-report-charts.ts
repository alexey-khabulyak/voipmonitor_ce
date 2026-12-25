import { createError } from 'h3'
import { sql, type Transaction, type RawBuilder } from 'kysely'
import type { Schema } from './db.ts'
import { chartColumns, chartTextFits, hasChartCache, trendColumns, trendIntervals, trendLabels, type ChartRow, type ChartList, type ChartPatch,
  type ChartPolicy, type ChartColumn } from '../../shared/nativeReportCharts.ts'

export const chartReadColumns=['id','daily_reports_id','data_table','config_chart',...chartColumns]
export const trendReadColumns=['id','daily_reports_id','config_chart',...trendColumns.filter(key=>key!=='typeTimeInterval')]
const chartTable=(type:11|113)=>type===11 ? 'daily_reports_charts' : 'daily_reports_cdr_trends_3d_charts'
export function chartPolicy(columns:{source:string,col:string,can_update?:number|string|null,encoding?:string|null}[],type:11|113=11):ChartPolicy|undefined {
  const available=columns.filter(c=>c.source===chartTable(type))
  const required=type===11 ? chartReadColumns : trendReadColumns
  if (!required.every(key=>available.some(c=>c.col===key))) return
  const encoding=available.find(c=>c.col==='description')?.encoding
  const keys:ChartColumn[]=type===11 ? chartColumns : trendColumns
  const fields=keys.filter(key=>available.some(c=>c.col===(key==='typeTimeInterval' ? 'config_chart' : key) && Number(c.can_update)===1) &&
    (key!=='description' || ['latin1','utf8','utf8mb3','utf8mb4'].includes(encoding ?? '')))
  return {fields,latin1:encoding==='latin1'}
}

// Match one literal top-level entry. Preserve the rest of the original JSON byte
// for byte, including large integer values, escapes and unknown filter fields.
export function intervalToken(raw:string|null) {
  if (!raw) return
  try {
    const parsed=JSON.parse(raw)
    if (typeof parsed?.typeTimeInterval!=='string' || !Object.hasOwn(trendLabels,parsed.typeTimeInterval)) return
    const matches=[...raw.matchAll(/"typeTimeInterval"\s*:\s*"([a-z0-9_]+)"/g)]
    const match=matches[0]
    if (matches.length!==1 || !match || match[1]!==parsed.typeTimeInterval) return
    const trial=raw.replace(match[0],'"typeTimeInterval":"changed"')
    if (JSON.parse(trial).typeTimeInterval!=='changed') return
    return {text:match[0],value:parsed.typeTimeInterval as string}
  } catch { return }
}

type IntervalTokens=Map<number,{text:string,value:string,bytes:number}>
export async function readReportCharts(db:Transaction<Schema>, id:number, lock:boolean, policy:ChartPolicy, type:11|113, mode?:string|null) {
  const schedule=mode==='at' || mode==='every' ? mode : undefined
  const keys=(type===11 ? chartReadColumns : trendReadColumns).filter(k=>k!=='daily_reports_id' && k!=='config_chart')
  const result=await sql<ChartRow & {fingerprint:string|null,config_chart?:string|null,bytes?:number}>`
    select ${sql.join(keys.map(key=>sql.ref(key)))},sha2(config_chart,256) as fingerprint
      ${type===113 ? sql`,config_chart,octet_length(config_chart) as bytes` : sql``}
    from ${sql.table(chartTable(type))} where daily_reports_id=${id}
    order by order_int,description,id ${lock ? sql`for update` : sql``}`.execute(db)
  const tokens:IntervalTokens=new Map()
  const rows=result.rows.map(({fingerprint,config_chart,bytes,...row})=>{
    if (type===113) {
      if (row.chart_scale!=null) row.chart_scale=Number(row.chart_scale.toPrecision(7))
      const token=intervalToken(config_chart ?? null)
      if (token && bytes) tokens.set(row.id,{...token,bytes})
      row.typeTimeInterval=token?.value ?? null
    }
    return row
  })
  const charts:ChartList={...policy,rows,schedule}
  return {charts,tokens,fingerprints:result.rows.map(row=>row.fingerprint)}
}

export function chartEdits(list:ChartList|undefined, changes:ChartPatch[]) {
  if (!list) throw createError({statusCode:403})
  const available=new Map(list.rows.map(row=>[row.id,row]))
  return changes.map(({id,patch})=>{
    const row=available.get(id)
    if (!row) throw createError({statusCode:403})
    available.delete(id)
    const keys=Object.keys(patch) as ChartColumn[]
    if (keys.some(key=>!list.fields.includes(key) || (key==='use_cache' && !hasChartCache(row))))
      throw createError({statusCode:403})
    if (patch.typeTimeInterval && (!row.typeTimeInterval || !list.schedule ||
        !Object.hasOwn(trendIntervals[list.schedule],patch.typeTimeInterval))) throw createError({statusCode:400})
    if ((patch.description && !chartTextFits(patch.description,list.latin1)) || keys.some(k=>row[k]===patch[k]))
      throw createError({statusCode:400})
    return {id,fields:keys.map(key=>({key,value:patch[key]}))}
  })
}

export async function updateReportCharts(db:Transaction<Schema>, reportId:number, allowed:RawBuilder<unknown>,
  list:ChartList|undefined, changes:ChartPatch[], type:11|113, tokens?:IntervalTokens) {
  for (const {id,fields} of chartEdits(list,changes)) {
    const set=fields.map(({key,value})=>{
      if (key!=='typeTimeInterval') return sql`${sql.ref(key)}=${value}`
      const token=tokens?.get(id)
      if (!token || typeof value!=='string' || token.bytes+value.length-token.value.length>65535)
        throw createError({statusCode:400})
      const replacement=token.text.replace('"'+token.value+'"','"'+value+'"')
      return sql`config_chart=replace(config_chart,${token.text},${replacement})`
    })
    const result=await sql`update ${sql.table(chartTable(type))} set ${sql.join(set)}
      where id=${id} and daily_reports_id=${reportId}
      and exists (select 1 from daily_reports r where ${allowed} and r.report_type=${type})`.execute(db)
    if (result.numAffectedRows!==BigInt(1)) throw createError({statusCode:409})
  }
}
