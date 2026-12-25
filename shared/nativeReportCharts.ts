import { z } from 'zod'

const flag=z.literal([0,1])
const size=z.int().min(1).max(32767).nullable()
export const chartOutput=z.strictObject({
  send_pdf:flag, pdf_page_orientation:flag, chart_enable_shadow:flag, chart_pdf_image_format:z.literal([1,2]),
})
export const chartOutputColumns=chartOutput.keyof().options
export const trendOutput=chartOutput.pick({send_pdf:true,pdf_page_orientation:true})
export const trendOutputColumns=trendOutput.keyof().options
export const trendIntervals={
  at:{yesterday:'Вчера',this_day:'Сегодня',last_2days:'Последние 2 дня',last_3days:'Последние 3 дня',last_7days:'Последние 7 дней'},
  every:{this_hour:'Текущий час',last_2hours:'Последние 2 часа',last_3hours:'Последние 3 часа',last_6hours:'Последние 6 часов',
    last_12hours:'Последние 12 часов',last_24hours:'Последние 24 часа'},
}
export type TrendSchedule=keyof typeof trendIntervals
export const trendLabels={...trendIntervals.at,...trendIntervals.every}
const editable=z.strictObject({
  description:z.string().trim().min(1).max(256).refine(value=>!/[<>\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\ud800-\udfff]/.test(value)),
  order_int:size, chart_width:size, chart_height:size, enabled:flag, previous_period:flag, use_cache:flag,
})
export const chartColumns=editable.keyof().options
const trends=editable.omit({previous_period:true,use_cache:true}).extend({chart_scale:z.number().min(0.5).max(2).nullable(),
  typeTimeInterval:z.enum(Object.keys(trendLabels))})
export const trendColumns=trends.keyof().options
export type ChartColumn=typeof chartColumns[number] | typeof trendColumns[number]
export const chartPatch=z.strictObject({
  id:z.int().positive().max(2147483647), patch:editable.partial().refine(v=>Object.keys(v).length>0),
})
export const trendPatch=chartPatch.extend({patch:trends.partial().refine(v=>Object.keys(v).length>0)})
export type ChartPatch={id:number,patch:z.infer<typeof chartPatch>['patch'] & z.infer<typeof trendPatch>['patch']}
export type ChartPolicy={fields:ChartColumn[], latin1:boolean}
export type ChartRow={id:number, data_table?:string|null, description:string|null, typeTimeInterval?:string|null,
  order_int:number|null, chart_width:number|null, chart_height:number|null, enabled:number|null,
  previous_period?:number|null, use_cache?:number|null, chart_scale?:number|null}
export type ChartList=ChartPolicy & {rows:ChartRow[],schedule?:TrendSchedule}

export const hasChartCache=(row:ChartRow)=>row.data_table==='cdr' || row.data_table==='message'
export const chartTextFits=(value:string,latin1:boolean)=>!latin1 || !/[^\x00-\xff]/.test(value)

export function chartChanges(before:ChartRow[], after:ChartRow[]) {
  const originals=new Map(before.map(row=>[row.id,row]))
  return after.flatMap(row=>{
    const original=originals.get(row.id)
    if (!original) return []
    const keys:ChartColumn[]=Object.hasOwn(original,'chart_scale') ? trendColumns : chartColumns
    const changed=keys.filter(key=>original[key]!==row[key])
    return changed.length ? [{id:row.id,patch:Object.fromEntries(changed.map(key=>[key,row[key]]))}] : []
  })
}

export function moveChart(rows:ChartRow[], index:number, step:-1|1) {
  const dest=index+step
  if (!rows[dest] || !rows[index]) return rows
  const sorted=rows.slice()
  sorted.splice(dest,0,...sorted.splice(index,1))
  return sorted.map((row,i)=>({...row,order_int:i+1}))
}
