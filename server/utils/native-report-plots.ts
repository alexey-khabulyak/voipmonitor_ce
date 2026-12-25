import { sensorBoundary,sensorUtcColumn } from './sensor-clock.ts'
import { createError } from 'h3'
import { sql, type Kysely } from 'kysely'
import { z } from 'zod'
import type { Schema } from './db.ts'
import { trendTemplates } from './native-report-trends.ts'
import { reportGraphics } from './summary-document.ts'
import { previewDays } from '../../shared/nativeReportPreview.ts'

function unsupported():never { throw createError({statusCode:422,statusMessage:'Unsupported report chart'}) }

const seriesTypes={
  s_count_all:{metric:'TCHS_count_all',label:'Total CDR',value:sql`count(*)`},
  mos_avg:{metric:'TCHS_mos_avg',label:'MOS',value:sql`avg(c.mos_min_mult10)/10`},
  packet_lost_avg:{metric:'TCHS_packet_lost_avg',label:'PL (%)',value:sql`avg(c.packet_loss_perc_mult1000)/1000`},
  jitter_avg:{metric:'TCHS_jitter_avg',label:'Jitter (ms)',value:sql`avg(c.jitter_mult10)/10`},
}
const empty=z.union([z.strictObject({}),z.tuple([]),z.literal('')]).nullish()
const off=z.union([z.literal(false),z.literal(0)]).nullish()
const config=z.strictObject({
  _typeChart:z.literal('CDR'),title:z.string().optional(),typeTimeInterval:z.literal('yesterday'),
  chartType:z.string(),timeAxis:z.enum(['TA_HOURS','TA_QUARTER','TA_MINUTES']),intervalOffset:off,
  filters:empty,dateFrom:z.null().optional(),dateTo:z.null().optional(),
  series:z.array(z.strictObject({
    varName:z.enum(['s_count_all','mos_avg','packet_lost_avg','jitter_avg']),
    chartType:z.string(),series:z.string(),series_a:z.string().optional(),series_b:z.string().nullish(),
    title:z.string().nullish(),color:z.string().regex(/^#[0-9a-f]{6}$/i).nullish(),
    baseType:z.literal('line').optional(),sideAxis:z.literal('left').optional(),primaryAxis:z.boolean().nullish(),
    lineType:z.literal('solid').nullish(),lineWidth:z.number().min(1).max(5).nullish(),
    filter:empty,timeOffset:off,multiSeriesIntervals:empty,param:empty,gauge:empty,
    smooth:off,markers:off,trend:off,fill:off,percent:off,perMinute:off,
  })).length(1),
})
export function dailyChartConfig(raw:string|null) {
  try {
    const parsed=config.parse(JSON.parse(raw || ''))
    const series=parsed.series[0]!
    const metric=seriesTypes[series.varName]
    if (metric.metric!==series.series) unsupported()
    return {metric,color:series.color || '#2776ab',width:series.lineWidth ?? 2,
      minutes:{TA_HOURS:60,TA_QUARTER:15,TA_MINUTES:1}[parsed.timeAxis]}
  } catch { unsupported() }
}

type SavedChart={description:string|null,chart_width:number,chart_height:number,config_chart:string|null,previous_period:number|null,data_table:string}
type Sample={bucket:number,value:number|string|null}
function dimensions(row:SavedChart) {
  const width=row.chart_width,height=row.chart_height
  if (!Number.isInteger(width) || !Number.isInteger(height) || width<240 || height<140 || width>2048 || height>1200) unsupported()
  return {width,height}
}

export function lineChart(row:SavedChart,config:ReturnType<typeof dailyChartConfig>,data:Sample[],date:string) {
  const {width,height}=dimensions(row)
  const {createCanvas}=reportGraphics()
  const image=createCanvas(width,height)
  const ctx=image.getContext('2d')
  ctx.fillStyle='#fff'
  ctx.fillRect(0,0,width,height)
  ctx.font='bold 14px ReportSans'
  ctx.fillStyle='#203a50'
  ctx.fillText(row.description || config.metric.label,12,20,width-24)
  ctx.font='11px ReportSans'
  ctx.fillStyle='#526879'
  ctx.fillText(config.metric.label+'   ·   '+date+' UTC',12,37,width-24)
  const slots=1440/config.minutes
  const values=Array<number|null>(slots).fill(config.metric.label==='Total CDR' ? 0 : null)
  for(const sample of data) if (sample.value!=null) values[Number(sample.bucket)]=Number(sample.value)
  const max=Math.max(1,...values.map(v=>v ?? 0))*1.05
  const left=49,right=width-24,bottom=height-25,top=48
  const x=(t:number)=>left+t*(right-left)
  const y=(v:number)=>bottom-(bottom-top)*v/max
  ctx.textAlign='right'
  ctx.strokeStyle='#d9e3eb'
  const ticks=height<200 ? 2 : 4
  for(let i=0;i<=ticks;i++) {
    const n=max*i/ticks,py=y(n)
    ctx.fillText(String(Number(n.toFixed(2))),left-6,py+4,left-9)
    ctx.beginPath();ctx.moveTo(left,py);ctx.lineTo(right,py);ctx.stroke()
  }
  ctx.textAlign='center'
  for(let h=0;h<=24;h+=width<440 ? 8 : 4) {
    ctx.fillText(String(h).padStart(2,'0')+':00',x(h/24),bottom+16)
  }
  ctx.fillStyle=ctx.strokeStyle=config.color
  ctx.lineWidth=config.width
  ctx.beginPath()
  let started=false
  values.forEach((v,i)=>{
    if (v==null) {started=false;return}
    const px=x((i+0.5)/slots),py=y(v)
    if (started) ctx.lineTo(px,py)
    else ctx.moveTo(px,py)
    if (!started && values[i+1]==null) ctx.fillRect(px-2,py-2,4,4)
    started=true
  })
  ctx.stroke()
  return image.toBuffer('image/png').toString('base64')
}

export async function dailyChartTemplates(db:Kysely<Schema>,id:number,type=11,lock=false) {
  if (type===113 || type===115) return trendTemplates(db,id,type,lock)
  return cdrTemplates(db,id,lock)
}

async function cdrTemplates(db:Kysely<Schema>,id:number,lock=false) {
  const {rows}=await sql<SavedChart>`select description,chart_width,chart_height,config_chart,previous_period,data_table
    from daily_reports_charts where daily_reports_id=${id} and enabled=1 order by order_int,description,id limit 13 ${lock ? sql`lock in share mode` : sql``}`.execute(db)
  if (!rows.length || rows.length>12) unsupported()
  for(const row of rows) {
    dimensions(row)
    if (row.data_table!=='cdr' || row.previous_period) unsupported()
    dailyChartConfig(row.config_chart)
  }
  return rows
}

export async function dailyCharts(db:Kysely<Schema>,id:number,now:number) {
  const rows=await cdrTemplates(db,id)
  const {start,end,from}=previewDays(1,'UTC',now)
  const images=[]
  for(const row of rows) {
    const cfg=dailyChartConfig(row.config_chart)
    const result=await sql<Sample>`select timestampdiff(minute,${start},${sensorUtcColumn(sql`c.calldate`,start,end)}) div ${cfg.minutes} bucket,
      ${cfg.metric.value} value from cdr c where c.calldate>=${sensorBoundary(start)} and c.calldate<${sensorBoundary(end)}
      group by bucket order by bucket`.execute(db)
    if (result.rows.length) images.push({name:row.description || cfg.metric.label,png:lineChart(row,cfg,result.rows,from)})
  }
  return images
}
