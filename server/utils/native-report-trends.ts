import { sensorBoundary,sensorUtcColumn } from './sensor-clock.ts'
import { createError } from 'h3'
import { sql, type Kysely } from 'kysely'
import { z } from 'zod'
import type { Schema } from './db.ts'
import { reportGraphics } from './summary-document.ts'
import { previewDays } from '../../shared/nativeReportPreview.ts'

function unsupported():never { throw createError({statusCode:422,statusMessage:'Unsupported CDR trend'}) }

const width=z.int().min(360).max(2048), height=z.int().min(200).max(1200)
const counts=['count_all','count_connected'] as const
const labels={count_all:'Total CDR',count_connected:'Connected CDR'}
type Key=typeof counts[number]
const trend=z.strictObject({
  type_chart:z.enum(counts),typeTimeInterval:z.literal('yesterday'),ip_side:z.literal('src'),
})
const columns=z.strictObject({count_all:z.strictObject({}),count_connected:z.strictObject({})})
const offset=z.union([z.literal(1),z.literal(7)])
const comparison=z.strictObject({
  ip_side:z.literal('src'),time_interval:z.literal('yesterday'),
  columns:z.union([columns,z.literal('count_all,count_connected')]),
  view_whole_day:z.literal(true),limit:z.int().min(1).max(10),sort_by:z.literal('count_all'),sort_dir:z.literal('DESC'),
  chart_width:width,chart_height:height,chart_columns:z.literal(2),chart_plotly_enable:z.literal(false),
  offset_days:offset,compare_offset_days:offset,
}).refine(value=>value.offset_days===value.compare_offset_days)

export function comparisonConfig(raw:string|null) {
  try { return comparison.parse(JSON.parse(raw || '')) } catch { unsupported() }
}
type Chart={description:string|null,chart_width:number,chart_height:number,chart_scale:number|null,config_chart:string|null}
export function trendConfig(row:Chart) {
  try {
    const config=trend.parse(JSON.parse(row.config_chart || ''))
    if (Number(row.chart_scale ?? 1)!==1) unsupported()
    return {key:config.type_chart,name:row.description || labels[config.type_chart],
      width:width.parse(row.chart_width),height:height.parse(row.chart_height)}
  } catch { unsupported() }
}

export async function trendTemplates(db:Kysely<Schema>,id:number,type:113|115,lock:boolean) {
  const suffix=lock ? sql`lock in share mode` : sql``
  if (type===115) {
    const {rows}=await sql<{config:string|null}>`select cdr_trends_comp_chart_config as config from daily_reports where id=${id} ${suffix}`.execute(db)
    return {comparison:comparisonConfig(rows[0]?.config ?? null)}
  }
  const {rows}=await sql<Chart>`select description,chart_width,chart_height,chart_scale,config_chart
    from daily_reports_cdr_trends_3d_charts where daily_reports_id=${id} and enabled=1
    order by order_int,description,id limit 13 ${suffix}`.execute(db)
  if (!rows.length || rows.length>12) unsupported()
  return {charts:rows.map(trendConfig)}
}

type Sample={ip:string,hour:number,count_all:number|string,count_connected:number|string}
function series() { return {count_all:Array<number>(24).fill(0),count_connected:Array<number>(24).fill(0)} }
type Series=ReturnType<typeof series>
const total=(v:number[])=>v.reduce((sum,n)=>sum+n,0)
export function groupTrend(rows:Sample[]) {
  const ips=new Map<string,Series>()
  for(const row of rows) {
    if (!row.ip || !Number.isInteger(row.hour) || row.hour<0 || row.hour>23) unsupported()
    const values=ips.get(row.ip) ?? series()
    for(const key of counts) {
      const n=Number(row[key])
      if (row[key]==null || !Number.isSafeInteger(n) || n<0) unsupported()
      values[key][row.hour]=values[key][row.hour]!+n
    }
    ips.set(row.ip,values)
  }
  return ips
}

async function sources(db:Kysely<Schema>,period:ReturnType<typeof previewDays>) {
  const {rows}=await sql<Sample>`select inet_ntoa(addr) ip,hour(${sensorUtcColumn(sql`from_time`,period.start,period.end)}) as hour,
    sum(count_all) count_all,sum(count_connected) count_connected from cdr_stat_values
    where from_time>=${sensorBoundary(period.start)} and from_time<${sensorBoundary(period.end)}
    group by addr,hour order by addr,hour limit 24001`.execute(db)
  if (rows.length>24000) unsupported()
  return groupTrend(rows)
}

function canvas(w:number,h:number,name:string) {
  const image=reportGraphics().createCanvas(w,h)
  const ctx=image.getContext('2d')
  ctx.fillStyle='#fff'
  ctx.fillRect(0,0,w,h)
  ctx.font='bold 14px ReportSans'
  ctx.fillStyle='#203a50'
  ctx.fillText(name,12,21,w-24)
  ctx.font='11px ReportSans'
  return {ctx,png:()=>image.toBuffer('image/png').toString('base64')}
}

// Keep each source on its own depth plane, with the same vertical scale.
export function trendPlot(chart:ReturnType<typeof trendConfig>,ips:Map<string,Series>,day:string) {
  const {width:w,height:h,name,key}=chart
  const depth=Math.floor((h-76)*0.46)
  if (ips.size>Math.min(24,Math.floor(depth/13))) unsupported()
  const {ctx,png}=canvas(w,h,name)
  const max=Math.max(1,...Array.from(ips.values(),s=>Math.max(...s[key])))
  const dy=depth/ips.size,dx=dy*0.62,step=(w-133-depth*0.62)/24
  const high=h-76-depth
  ctx.fillText(labels[key]+'   ·   '+day+' UTC   ·   max '+max,12,39,w-24)
  const rows=Array.from(ips)
  for(let i=rows.length-1;i>=0;i--) {
    const [ip,values]=rows[i]!
    const left=110+dx*i,base=h-24-dy*i
    ctx.fillStyle='#334d60'
    ctx.textAlign='right'
    ctx.fillText(ip,left-6,base+3,100)
    ctx.fillStyle='#d5e0e8'
    ctx.fillRect(left,base,24*step,1)
    ctx.textAlign='center'
    values[key].forEach((value,hour)=>{
      const x=left+hour*step,y=base-high*value/max
      if (!i && !(hour%4)) {
        ctx.fillStyle='#526879'
        ctx.fillText(String(hour).padStart(2,'0')+':00',x+step/2,base+16)
      }
      if (!value) return
      const bar=step*0.76,side=Math.min(5,dx*0.45,step*0.32)
      ctx.fillStyle='#3585b7'
      ctx.fillRect(x,y,bar,base-y)
      ctx.fillStyle='#235b81'
      ctx.beginPath();ctx.moveTo(x+bar,y);ctx.lineTo(x+bar+side,y-side)
      ctx.lineTo(x+bar+side,base-side);ctx.lineTo(x+bar,base);ctx.fill()
      ctx.fillStyle='#86c3de'
      ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+side,y-side)
      ctx.lineTo(x+bar+side,y-side);ctx.lineTo(x+bar,y);ctx.fill()
    })
  }
  return {name,png:png()}
}

type Comparison=ReturnType<typeof comparisonConfig>
function comparisonPlot(cfg:Comparison,ip:string,key:Key,days:string[],values:number[][]) {
  const {chart_width:w,chart_height:h}=cfg
  const name=ip+'   ·   '+labels[key]+'   ·   UTC'
  const {ctx,png}=canvas(w,h,name)
  const max=Math.max(1,...values.flat())
  const x=(hour:number)=>52+(w-76)*hour/24,y=(n:number)=>h-25-(h-83)*n/max
  ctx.strokeStyle='#d9e3eb'
  ctx.fillStyle='#526879'
  ctx.textAlign='right'
  for(let i=0;i<=4;i++) {
    const n=max*i/4
    ctx.fillText(String(n),46,y(n)+4,43)
    ctx.beginPath();ctx.moveTo(x(0),y(n));ctx.lineTo(x(24),y(n));ctx.stroke()
  }
  ctx.textAlign='center'
  for(let i=0;i<=24;i+=4) ctx.fillText(String(i).padStart(2,'0')+':00',x(i),h-9)
  ctx.textAlign='left'
  values.forEach((v,i)=>{
    ctx.strokeStyle=ctx.fillStyle=i ? '#b15319' : '#2474ac'
    ctx.lineWidth=2
    ctx.setLineDash(i ? [5,3] : [])
    ctx.fillText(days[i]+'  ('+total(v)+')',12+i*w/2,40,w/2-18)
    ctx.beginPath()
    v.forEach((n,j)=>ctx.lineTo(x(j+0.5),y(n)))
    ctx.stroke()
  })
  return {name,png:png()}
}

export function compareDays(cfg:Comparison,days:string[],current:Map<string,Series>,previous:Map<string,Series>) {
  const images=[],lines=[]
  const sources=Array.from(current).sort((a,b)=>total(b[1].count_all)-total(a[1].count_all)).slice(0,cfg.limit)
  for(const [ip,today] of sources) {
    const before=previous.get(ip) ?? series()
    for(const key of counts) {
      const values=[today[key],before[key]]
      images.push(comparisonPlot(cfg,ip,key,days,values))
      lines.push([ip,labels[key],...values.map(v=>String(total(v)))])
    }
  }
  return {images,tables:[{headings:['IP','CDR',...days],lines}]}
}

export async function trendReport(db:Kysely<Schema>,id:number,type:113|115,now:number) {
  const {charts,comparison}=await trendTemplates(db,id,type,false)
  const yesterday=previewDays(1,'UTC',now)
  const current=await sources(db,yesterday)
  if (!current.size) return {images:[]}
  if (comparison) {
    const previous=previewDays(1,'UTC',now-comparison.compare_offset_days*86400000)
    return compareDays(comparison,[yesterday.from,previous.from],current,await sources(db,previous))
  }
  return {images:charts.map(chart=>trendPlot(chart,current,yesterday.from))}
}
