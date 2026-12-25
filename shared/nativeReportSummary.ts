import { z } from 'zod'

// Configure Daily Reports → CDR Summary Report. The strings are the values
// stored in daily_reports, including the case of lastSIPresponse.
export const summaryGroupLabels:Record<string,string> = {
  lastSIPresponse:'Ответ SIP',
  sipcallerip:'SIP IP стороны A', sipcalledip:'SIP IP стороны B',
  sipcallerip_group:'Группа SIP IP стороны A', sipcalledip_group:'Группа SIP IP стороны B',
  caller:'Номер A', called:'Номер B',
  caller_number__country_by_called:'Номер A и страна номера B',
  caller_number_domain:'Номер и домен A', called_number_domain:'Номер и домен B',
  caller_group:'Группа номеров A', called_group:'Группа номеров B',
  a_ua:'User-Agent A', b_ua:'User-Agent B',
  country_by_sipcallerip:'Страна по SIP IP стороны A', country_by_sipcalledip:'Страна по SIP IP стороны B',
  country_by_caller:'Страна номера A', country_by_called:'Страна номера B',
  country_by_caller_with_napa:'Страна номера A с NAPA', country_by_called_with_napa:'Страна номера B с NAPA',
  number_of_calls:'Количество звонков', by_minutes:'По минутам', by_hours:'По часам', by_days:'По дням',
}

export type SummaryCatalog = {
  headers:{key:string,name:string}[]
  metrics:string[]
}

export function summaryLayout(group:unknown) {
  const name=String(group)
  return {
    preferences:['sipcallerip_group','sipcalledip_group','caller_group','called_group'].includes(name),
    columns:name!=='number_of_calls',
    sort:!['number_of_calls','by_minutes','by_hours','by_days'].includes(name),
  }
}

export function summarySelection(raw:unknown) {
  return typeof raw==='string' && raw ? raw.split(',') : []
}

export function summarySortKeys(selected:string[]) {
  return ['cnt_all', ...selected.filter(key=>key!=='cps_max' && key!=='cps_avg')]
}

const simple:Record<string,string>={
  cnt_all:'Количество звонков',total_perc:'Доля звонков, %',duration_all:'Длительность',
  asr_all:'ASR',ner_all:'NER',seer_all:'SEER',acd_all:'ACD',cps_max:'CPS макс.',cps_avg:'CPS ср.',
  price_operator:'Стоимость оператора',price_customer:'Стоимость клиента',price_difference:'Разница стоимости',
  ringing_time:'Время вызова',hold_time:'Время удержания',
}
const series:Record<string,string>={
  response_time_100:'Время до 100 Trying',mos:'MOS',mos_xr_avg:'MOS XR ср.',mos_xr_min:'MOS XR мин.',
  mos_silence_avg:'MOS Silence ср.',mos_silence_min:'MOS Silence мин.',mos_lqo:'MOS LQO',
  packets_lost:'Потери пакетов',jitter:'Джиттер',delay:'Задержка',pdd:'PDD',pbd:'PBD',
  rtcp_maxfr:'RTCP FR макс.',rtcp_avgfr:'RTCP FR ср.',rtcp_maxjitter:'Джиттер RTCP макс.',
  rtcp_avgjitter:'Джиттер RTCP ср.',rtcp_maxrtd:'RTCP RTD макс.',rtcp_avgrtd:'RTCP RTD ср.',
  silence:'Тишина',silence_end:'Тишина в конце',clipping:'Клиппинг',
}

export function summaryMetricLabel(key:string,t:(key:string)=>string) {
  if (Object.hasOwn(simple,key)) return t(simple[key]!)
  const base=key.replace(/(_perc9[59])?_all$/,'').replace(/_(caller|called)$/,'')
  if (!Object.hasOwn(series,base)) return key
  const side=key.includes('_caller') ? ' A' : key.includes('_called') ? ' B' : ''
  const percentile=key.includes('_perc95_') ? ' · P95' : key.includes('_perc99_') ? ' · P99' : ''
  return t(series[base]!)+side+percentile
}

// Generate only the combinations offered by the original column selector.
// RTCP base fields have no "_all" suffix, unlike their percentiles.
export function summaryMetrics(has:(key:string)=>boolean,rtp:boolean,billing:boolean) {
  const keys=['total_perc','duration_all','asr_all','ner_all','seer_all','acd_all']
  const add=(base:string)=>keys.push(base.startsWith('rtcp_') ? base : base+'_all',base+'_perc95_all',base+'_perc99_all')
  if (has('response_time_100')) add('response_time_100')
  if (rtp) {
    if (has('mos_min_mult10')) add('mos')
    for (const source of ['xr','silence','lqo']) {
      const prefix='mos_'+source
      for (const quality of source==='lqo' ? [''] : ['_avg','_min']) {
        const col=prefix+(quality==='_min' ? '_min' : '')+'_mult10'
        if (!has('a_'+col) || !has('b_'+col)) continue
        if (quality) add(prefix+quality)
        add(prefix+quality+'_caller')
        add(prefix+quality+'_called')
      }
    }
    if (has('lost')) add('packets_lost')
    if (has('jitter_mult10')) add('jitter')
    if (has('delay_avg_mult100')) add('delay')
  }
  add('pdd')
  if (has('post_bye_delay')) add('pbd')
  keys.push('cps_max','cps_avg')
  if (rtp) {
    for (const field of ['maxfr','avgfr_mult10','maxjitter','avgjitter_mult10','maxrtd_mult10','avgrtd_mult10']) {
      if (has('a_rtcp_'+field) && has('b_rtcp_'+field)) add('rtcp_'+field.replace('_mult10',''))
    }
    for (const field of ['silence','silence_end','clipping_div3']) {
      if (has('caller_'+field) && has('called_'+field)) add(field.replace('_div3',''))
    }
  }
  if (billing) keys.push('price_operator','price_customer','price_difference')
  keys.push('ringing_time')
  if (has('hold')) keys.push('hold_time')
  return keys
}

const known=new Set(summaryMetrics(()=>true,true,true))
export const summaryColumnLimit=2048
const list=z.string().max(summaryColumnLimit).refine(raw=>{
  const selected=summarySelection(raw)
  return selected.length>0 && new Set(selected).size===selected.length && selected.every(key=>known.has(key))
})
export const summaryFields=z.strictObject({
  cdr_sum_type:z.string().max(100).refine(key=>Object.hasOwn(summaryGroupLabels,key) ||
    /^custom_header_(?:[1-9]\d{0,3}_(?:[1-9]|10)|_[a-zA-Z0-9_-]+)$/.test(key)),
  group_pref_type:z.enum(['larger','smaller']).nullable(),
  group_pref_by_filter:z.literal([0,1]),
  cdr_sum_columns:list.nullable(),
  cdr_sum_sort_by:z.string().refine(key=>key==='cnt_all' || (known.has(key) && !key.startsWith('cps_'))),
  cdr_sum_sort_dir:z.enum(['ASC','DESC']),
  cdr_sum_max_rows:z.int().min(0).max(10000).nullable(),
})
export const summaryColumns=summaryFields.keyof().options
export function summaryActive(group:unknown) {
  const mode=summaryLayout(group)
  return summaryColumns.filter(key=>{
    if (key==='cdr_sum_type') return true
    if (key.startsWith('group_pref_')) return mode.preferences
    if (key==='cdr_sum_columns') return mode.columns
    return mode.sort
  })
}
