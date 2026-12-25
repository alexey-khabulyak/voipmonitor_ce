import { z } from 'zod'

export const comparisonOrders={
  ASC:'По возрастанию',DESC:'По убыванию',
  ASC_diff_perc:'Разница в % по возрастанию',DESC_diff_perc:'Разница в % по убыванию',
  ASC_abs_diff_perc:'Модуль разницы в % по возрастанию',DESC_abs_diff_perc:'Модуль разницы в % по убыванию',
}
export const comparisonLabels:Record<string,string>={
  count_all:'Количество звонков',count_connected:'Соединённые звонки',
  count_lsr_3:'SIP 3xx',count_lsr_4:'SIP 4xx',count_lsr_5:'SIP 5xx',count_lsr_6:'SIP 6xx',count_lsr_5_6:'SIP 5xx + 6xx',
  cc_avg:'CC ср.',cc_min:'CC мин.',cc_max:'CC макс.',cps_avg:'CPS ср.',cps_min:'CPS мин.',cps_max:'CPS макс.',
  minutes:'Минуты',acd:'ACD',asr:'ASR',ner:'NER',seer:'SEER',price_customer:'Стоимость клиента',price_operator:'Стоимость оператора',
  mos_avg:'MOS ср.',mos_perc95:'MOS P95',mos_perc99:'MOS P99',
  packet_loss_avg:'Потери пакетов ср.',packet_loss_perc95:'Потери пакетов P95',packet_loss_perc99:'Потери пакетов P99',
  jitter_avg:'Джиттер ср.',jitter_perc95:'Джиттер P95',jitter_perc99:'Джиттер P99',
  delay_avg:'Задержка ср.',delay_perc95:'Задержка P95',delay_perc99:'Задержка P99',
}
export const comparisonMetrics=Object.keys(comparisonLabels)
const size=z.int().positive().max(2147483647).nullable()
const metric=z.enum(comparisonMetrics)
export const comparisonFields=z.strictObject({
  ip_side:z.enum(['src','dst']),time_interval:z.enum(['today','yesterday']),
  limit:size,chart_width:size,chart_height:size,chart_columns:size,view_whole_day:z.boolean(),
  columns:z.array(metric).max(comparisonMetrics.length).refine(keys=>new Set(keys).size===keys.length),
  sort_by:metric.nullable(),sort_dir:z.enum(Object.keys(comparisonOrders)),
})
export const comparisonKeys=comparisonFields.keyof().options
export const comparisonPatch=comparisonFields.partial().refine(value=>Object.keys(value).length>0)
export type ComparisonValues=z.infer<typeof comparisonPatch>
export type ComparisonPolicy={writable:boolean,destination:boolean}
export type ComparisonEditor={values:ComparisonValues,fields:(keyof ComparisonValues)[],metrics:string[],destination:boolean}

export function comparisonChanges(before:ComparisonValues,after:ComparisonValues) {
  return Object.fromEntries(comparisonKeys.filter(key=>JSON.stringify(before[key])!==JSON.stringify(after[key]))
    .map(key=>[key,after[key]]))
}
