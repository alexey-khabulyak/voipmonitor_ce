<script setup lang="ts">
import { delayLimits, diagnosticActive, diagnosticTypes, incompleteDelay, parameterChange, parameterPatch, usesRtpIp, validParameters,
  type ParameterColumn, type ParameterValues, type ReportParameters } from '#shared/nativeReportParameters'
import { reportTypeNames } from '#shared/nativeReports'
import { summaryColumnLimit } from '#shared/nativeReportSummary'
import { chartChanges, chartTextFits, type ChartRow } from '#shared/nativeReportCharts'
import { comparisonChanges, type ComparisonValues } from '#shared/nativeReportComparison'

const props=defineProps<{ report:{id:number,name:string|null,type?:number|null} }>()
const emit=defineEmits<{ close:[], saved:[] }>()
const { t,locale }=useUiLanguage()
const path='/api/native-report-parameters'
const query={id:props.report.id}
const original=shallowRef<ReportParameters>()
const form=ref<ParameterValues>()
const chartRows=ref<ChartRow[]>([])
const comparison=ref<ComparisonValues>({})
const comparisonEdits=computed(()=>comparisonChanges(original.value?.comparison?.values ?? {},comparison.value))
const chartEdits=computed(()=>chartChanges(original.value?.charts?.rows ?? [],chartRows.value))
const invalidEncoding=computed(()=>chartEdits.value.some(edit=>typeof edit.patch.description==='string' &&
  !chartTextFits(edit.patch.description,!!original.value?.charts?.latin1)))
const saving=ref(false)
const warning=ref('')
const confirmDelay=ref(false)
const patch=computed(()=>original.value && form.value
  ? parameterPatch(original.value.type,original.value.values,form.value) : {})
const tooLong=computed(()=>String(patch.value.cdr_sum_columns ?? '').length>summaryColumnLimit)
const dirty=computed(()=>(Object.keys(patch.value).length>0 || chartEdits.value.length>0 || Object.keys(comparisonEdits.value).length>0)
  && !tooLong.value && !invalidEncoding.value)
const alertText=computed(()=>{
  if (invalidEncoding.value) return 'Кодировка описания графика в MySQL — latin1. Замените неподдерживаемые символы.'
  if (tooLong.value) return 'Список столбцов превышает лимит MySQL в 2048 символов. Снимите часть отметок.'
  if (confirmDelay.value && !warning.value) return 'Для PDV заполнено только одно из двух полей. Сохранить всё равно?'
  return warning.value
})
const locked=(key:ParameterColumn)=>!original.value?.fields.includes(key)
const charts=(['call_problems_charts','call_problems_charts_3d'] as const).map(key=>({
  key,label:key==='call_problems_charts' ? 'Графики' : '3D-графики',
  width:`${key}_width` as const,height:`${key}_height` as const,scale:`${key}_scale` as const,
}))
const chartOptions=[
  {key:'call_problems_charts_left_aligned',label:'Выровнять графики по левому краю'},
  {key:'call_problems_repeat_header',label:'Повторять заголовок'},
] as const
const metrics:{key:ParameterColumn,label:string,side?:ParameterColumn,max?:number,step?:string}[]=[
  {key:'mos_lt',label:'MOS <',side:'mos_side',max:5,step:'any'},
  {key:'mos_xr_avg_lt',label:'MOS XR ср. <',side:'mos_xr_avg_side',max:5,step:'any'},
  {key:'mos_xr_min_lt',label:'MOS XR мин. <',side:'mos_xr_min_side',max:5,step:'any'},
  {key:'mos_silence_avg_lt',label:'MOS Silence ср. <',side:'mos_silence_avg_side',max:5,step:'any'},
  {key:'mos_silence_min_lt',label:'MOS Silence мин. <',side:'mos_silence_min_side',max:5,step:'any'},
  {key:'mos_lqo_caller_lt',label:'MOS LQO A <',max:5,step:'any'},
  {key:'mos_lqo_called_lt',label:'MOS LQO B <',max:5,step:'any'},
  {key:'packets_lost_perc_gt',label:'Потери пакетов, % >',side:'packets_lost_side',max:100,step:'0.01'},
  {key:'jitter_gt',label:'Джиттер, мс >',side:'jitter_side',step:'any'},
  {key:'delay_limit_ge',label:'PDV, мс ≥',side:'delay_side'},
  {key:'delay_count_gt',label:'Число пакетов >'},
  {key:'silence_gt',label:'Тишина, % >',side:'silence_side',max:100},
  {key:'silence_end_gt',label:'Тишина в конце, с >'},
  {key:'clipping_gt',label:'Клиппинг >',side:'clipping_side'},
  {key:'duration_gt',label:'Длительность, с >'},
  {key:'pdd_gt',label:'PDD >'},
  {key:'pdd_lt',label:'PDD <'},
]
const filters=[
  {key:'rtp_ip',group:'cb_rtp_ip_groups_id',label:'IP RTP',groupLabel:'Группа IP RTP'},
  {key:'ip',group:'cb_ip_groups_id',label:'IP-адреса',groupLabel:'Группа IP'},
  {key:'number',group:'cb_number_groups_id',label:'Номера',groupLabel:'Группа номеров'},
] as const
const shownMetrics=computed(()=>metrics.filter(m=>Object.hasOwn(form.value ?? {},m.key)))
const shownFilters=computed(()=>filters.filter(f=>form.value && (f.key!=='rtp_ip' || usesRtpIp(form.value)) &&
  (Object.hasOwn(form.value,f.key) || Object.hasOwn(form.value,f.group))))
const week=computed(()=>{
  const format=new Intl.DateTimeFormat(locale.value,{weekday:'short',timeZone:'UTC'})
  return [2,3,4,5,6,7,1].map(day=>({id:String(day),name:format.format(Date.UTC(2023,0,day))}))
})
const days=computed({
  get:()=>String(form.value?.cc_interval_days_of_week ?? '').split(',').filter(Boolean),
  set:(value:string[])=>{ if(form.value) form.value.cc_interval_days_of_week=value.sort().join(',') || null },
})
function numberInput(key:ParameterColumn,event:Event) {
  const input=event.target as HTMLInputElement
  if (form.value) form.value[key]=input.value==='' ? null : input.valueAsNumber
}
onMounted(async()=>{
  try {
    const data=await $fetch<ReportParameters>(path,{query,retry:0})
    if (data.type!==props.report.type) throw Error()
    original.value=data
    chartRows.value=data.charts?.rows.map(row=>({...row})) ?? []
    comparison.value={...data.comparison?.values}
    form.value={...data.values}
  } catch { warning.value='Не удалось загрузить настройки отчёта.' }
})
async function save() {
  const data=original.value
  if (!data || !form.value || !dirty.value || saving.value) return
  const body=parameterChange.safeParse({revision:data.revision,type:data.type,patch:patch.value,
    ...(chartEdits.value.length ? {charts:chartEdits.value} : {}),
    ...(Object.keys(comparisonEdits.value).length ? {comparison:comparisonEdits.value} : {}),
    ...(data.type===1 && confirmDelay.value ? {confirmIncompleteDelay:true} : {})})
  if (!body.success || !validParameters(data.type,form.value)) {
    warning.value=data.type===1 ? 'Проверьте пороги, диапазон PDD и списки адресов и номеров.'
      : data.type===11 || data.type===113 ? 'Проверьте описание, порядок и размеры графиков.'
      : data.type===12 ? 'Укажите IP или группу прокси, оба порога MOS и заголовок CDR.'
      : data.type===114 ? 'Проверьте списки оповещений.'
      : data.type===115 ? 'Проверьте показатели, размеры и сортировку трендов.'
      : data.type===116 ? 'Проверьте тип диагностики, размеры и масштаб графиков.'
      : data.type===14 ? 'Проверьте группировку, столбцы, сортировку и лимит строк.' : 'Проверьте интервал и количество интервалов.'
    return
  }
  if (data.type===1 && incompleteDelay(form.value) && !confirmDelay.value) {
    confirmDelay.value=true
    return
  }
  saving.value=true
  try {
    await $fetch(path,{method:'PUT',query,body:body.data,retry:0})
    emit('saved')
  } catch (e) {
    warning.value=[403,409].includes((e as {statusCode?:number}).statusCode ?? 0)
      ? 'Отчёт или права изменились. Отмените правку и обновите список.'
      : 'Не удалось сохранить изменения.'
  } finally { saving.value=false }
}
</script>

<template>
  <NativeReportDialog title="Параметры отчёта" :report="report" :dirty="dirty" :saving="saving"
    :warning="alertText"
    :confirm="confirmDelay ? 'Всё равно сохранить' : undefined" @save="save" @close="emit('close')">
    <div v-if="form && original" class="parameter-scroll">
      <fieldset :disabled="saving" @input="warning = ''; confirmDelay = false">
        <template v-if="original.type === 1">
          <div class="metric heading"><b>{{ t('Условия RTP') }}</b><b>{{ t('Порог') }}</b><b>{{ t('Сторона') }}</b></div>
          <div v-for="m in shownMetrics" :key="m.key" class="metric">
            <label :for="m.key">{{ t(m.label).replace(/ ([<>≥])$/, '\u00a0$1') }}</label>
            <select v-if="m.key==='delay_limit_ge'" :id="m.key" v-model="form.delay_limit_ge" :disabled="locked(m.key)">
              <option :value="null">—</option>
              <option v-for="limit in delayLimits" :key="limit" :value="limit">{{ limit }}</option>
            </select>
            <input v-else :id="m.key" type="number" min="0" :max="m.max ?? 2147483647" :step="m.step ?? 1"
              :value="form[m.key]" :disabled="locked(m.key)" @input="numberInput(m.key,$event)" />
            <select v-if="m.side && m.side in form" :id="m.side" v-model="form[m.side]" :disabled="locked(m.side)"
              :aria-label="t(m.label) + ' · ' + t('Сторона')">
              <option :value="0">{{ t(m.key.startsWith('mos_') ? 'Минимум' : 'Максимум') }}</option>
              <option :value="1">{{ t('Сторона A') }}</option>
              <option :value="2">{{ t('Сторона B') }}</option>
              <option :value="3">{{ t('По IP RTP') }}</option>
            </select>
          </div>
          <div class="checks">
            <label v-if="'one_way' in form"><input v-model="form.one_way" type="checkbox" :true-value="1" :false-value="0" :disabled="locked('one_way')" />{{ t('Односторонний звук') }}</label>
            <label v-if="'without_stream' in form"><input v-model="form.without_stream" type="checkbox" :true-value="1" :false-value="0" :disabled="locked('without_stream')" />{{ t('Без RTP') }}</label>
          </div>
          <div v-for="f in shownFilters" :key="f.key" class="filters">
            <label v-if="f.group in form && (f.key==='number' ? original.numberGroups : original.ipGroups)">
              {{ t(f.groupLabel) }}
              <select :id="f.group" v-model="form[f.group]" :disabled="locked(f.group)">
                <option :value="null">—</option>
                <option v-for="g in f.key==='number' ? original.numberGroups : original.ipGroups" :key="g.id" :value="g.id">{{ g.name || g.id }}</option>
              </select>
            </label>
            <label v-if="f.key in form">{{ t(f.label) }}
              <textarea :id="f.key" :value="form[f.key] ?? ''" :disabled="locked(f.key)" rows="2" maxlength="65535"
                :required="f.key==='rtp_ip' && !form.cb_rtp_ip_groups_id"
                @input="form[f.key]=($event.target as HTMLTextAreaElement).value || null" />
            </label>
          </div>
        </template>
        <NativeReportCharts v-else-if="[11,113,115].includes(original.type)" v-model="form" v-model:rows="chartRows"
          :original="original" @update:rows="warning = ''">
          <NativeReportComparison v-if="original.comparison" v-model="comparison" :editor="original.comparison"
            @update:model-value="warning = ''" />
          <p v-else>{{ t('Параметры сравнения недоступны.') }}</p>
        </NativeReportCharts>
        <template v-else-if="original.type===12">
          <b>{{ t('Снижение MOS на прокси') }}</b>
          <div class="filters">
            <label v-if="original.ipGroups || form.cb_pmd_proxy_ip_groups_id">{{ t('Группа IP прокси') }}
              <select id="cb_pmd_proxy_ip_groups_id" v-model="form.cb_pmd_proxy_ip_groups_id" :disabled="locked('cb_pmd_proxy_ip_groups_id')">
                <option :value="null">—</option>
                <option v-if="form.cb_pmd_proxy_ip_groups_id && !original.ipGroups?.some(g=>g.id===form?.cb_pmd_proxy_ip_groups_id)"
                  :value="form.cb_pmd_proxy_ip_groups_id" disabled>#{{ form.cb_pmd_proxy_ip_groups_id }}</option>
                <option v-for="g in original.ipGroups" :key="g.id" :value="g.id">{{ g.name || g.id }}</option>
              </select>
            </label>
            <label>{{ t('IP прокси') }}
              <textarea id="pmd_proxy_ip" rows="2" maxlength="256" :value="form.pmd_proxy_ip ?? ''"
                :required="!form.cb_pmd_proxy_ip_groups_id" :disabled="locked('pmd_proxy_ip')"
                @input="form.pmd_proxy_ip=($event.target as HTMLTextAreaElement).value || null" />
            </label>
          </div>
          <div class="filters">
            <label v-for="key in (['pmd_mos_border_1','pmd_mos_border_2'] as const)" :key="key">
              {{ key==='pmd_mos_border_1' ? 'MOS <' : 'MOS >' }}
              <input :id="key" type="number" min="0" max="5" step="any" required :disabled="locked(key)"
                :value="form[key]" @input="numberInput(key,$event)" />
            </label>
          </div>
          <div class="filters">
            <label>{{ t('Заголовок CDR') }}
              <select id="pmd_cdr_custom_headers_id" v-model="form.pmd_cdr_custom_headers_id"
                required :disabled="locked('pmd_cdr_custom_headers_id')">
                <option v-if="!form.pmd_cdr_custom_headers_id" :value="null" disabled>—</option>
                <option v-else-if="!original.proxyHeaders?.some(h=>h.id===form?.pmd_cdr_custom_headers_id)"
                  :value="form.pmd_cdr_custom_headers_id" disabled>#{{ form.pmd_cdr_custom_headers_id }}</option>
                <option v-for="h in original.proxyHeaders" :key="h.id" :value="h.id">{{ h.name }}</option>
              </select>
            </label>
          </div>
          <p v-if="!original.proxyHeaders?.length">{{ t('Нет доступных заголовков CDR.') }}</p>
          <div class="checks">
            <label><input id="pmd_detail" v-model="form.pmd_detail" type="checkbox" :true-value="1" :false-value="0"
              :disabled="locked('pmd_detail')" />{{ t('Детализация') }}</label>
          </div>
        </template>
        <template v-else-if="original.type===116">
          <div class="filters">
            <label>{{ t('Тип диагностики') }}
              <select id="call_problems_type" v-model="form.call_problems_type" required :disabled="locked('call_problems_type')">
                <option v-if="!form.call_problems_type" :value="null" disabled>—</option>
                <option v-for="(label,key) in diagnosticTypes" :key="key" :value="key">{{ t(label) }}</option>
              </select>
            </label>
          </div>
          <section v-for="chart in charts" :key="chart.key" :aria-label="t(chart.label)">
            <div class="checks">
              <label><input :id="chart.key" v-model="form[chart.key]" type="checkbox" :true-value="1" :false-value="0"
                :disabled="locked(chart.key)" />{{ t(chart.label) }}</label>
            </div>
            <div class="filters chart-size">
              <label v-for="key in [chart.width,chart.height]" :key="key">{{ t(key===chart.width ? 'Ширина' : 'Высота') }}
                <input :id="key" type="number" min="1" max="32767" :value="form[key]"
                  :disabled="locked(key) || !diagnosticActive(key,form)" @input="numberInput(key,$event)" />
              </label>
              <label>{{ t('Масштаб') }}
                <input :id="chart.scale" type="number" min="0.2" max="4" step="0.1" :value="form[chart.scale]"
                  :disabled="locked(chart.scale) || !diagnosticActive(chart.scale,form)" @input="numberInput(chart.scale,$event)" />
              </label>
            </div>
          </section>
          <div class="checks">
            <label v-for="{key,label} in chartOptions" :key="key">
              <input :id="key" v-model="form[key]" type="checkbox" :true-value="1" :false-value="0"
                :disabled="locked(key) || !diagnosticActive(key,form)" />{{ t(label) }}
            </label>
          </div>
        </template>
        <NativeReportAlerts v-else-if="original.type===114 && original.alerts" v-model="form"
          :catalog="original.alerts" :fields="original.fields" @update:model-value="warning = ''" />
        <NativeReportSummary v-else-if="original.type===14 && original.summary" v-model="form"
          :catalog="original.summary" :fields="original.fields" @update:model-value="warning = ''" />
        <template v-else>
          <b>{{ t(reportTypeNames[original.type]!) }}</b>
          <div class="filters">
            <label>{{ t('Метод расчёта') }}
              <select id="cc_aggreg_type" v-model="form.cc_aggreg_type" :disabled="locked('cc_aggreg_type')">
                <option :value="0">{{ t('Максимум') }}</option><option :value="1">{{ t('Среднее') }}</option>
              </select>
            </label>
            <label>{{ t('Интервал') }}
              <select id="cc_interval_type" v-model="form.cc_interval_type" :disabled="locked('cc_interval_type')" required>
                <option :value="null">—</option>
                <option :value="1">{{ t('Минуты') }}</option><option :value="2">{{ t('Часы') }}</option><option :value="3">{{ t('Дни') }}</option>
              </select>
            </label>
            <label>{{ t('Количество интервалов') }}
              <input id="cc_interval_count" type="number" min="1" max="10080" required :disabled="locked('cc_interval_count')"
                :value="form.cc_interval_count" @input="numberInput('cc_interval_count',$event)" />
            </label>
            <label v-if="form.cc_interval_type===1 || form.cc_interval_type===2">{{ t('Группировка интервалов') }}
              <input id="cc_interval_agregation" type="number" min="0" max="100" :disabled="locked('cc_interval_agregation')"
                :value="form.cc_interval_agregation" @input="numberInput('cc_interval_agregation',$event)" />
            </label>
          </div>
          <div v-if="form.cc_interval_type===3" role="group" :aria-label="t('Дни недели')">
            {{ t('Дни недели') }}
            <div class="checks week">
              <label v-for="day in week" :key="day.id"><input v-model="days" type="checkbox" :value="day.id" :disabled="locked('cc_interval_days_of_week')" />{{ day.name }}</label>
            </div>
          </div>
        </template>
        <p>{{ t('Отчёт останется отключённым. Письма отправляться не будут.') }}</p>
      </fieldset>
    </div>
    <p v-else-if="!warning" role="status">{{ t('Загрузка…') }}</p>
  </NativeReportDialog>
</template>

<style scoped>
.parameter-scroll { min-height:0; overflow:auto }
fieldset { min-width:0; margin:0; padding:9px 10px; border:0 }
.metric { display:grid; grid-template-columns:minmax(0,1fr) 22% 30%; gap:6px; align-items:center; padding:2px 0 }
.heading { color:var(--ui-muted); border-bottom:1px solid var(--ui-line); padding-bottom:5px; margin-bottom:3px }
.filters { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; margin:9px 0 }
.filters label { display:grid; align-content:start; min-width:0; gap:4px }
.filters label:only-child { grid-column:1 / -1 }
.filters.chart-size { grid-template-columns:repeat(3,minmax(0,1fr)); margin:5px 0 12px }
input:not([type=checkbox]),select,textarea { box-sizing:border-box; min-width:0; width:100%; font:inherit; height:26px; padding:2px 4px; border:1px solid var(--ui-line); border-radius:3px }
textarea { height:auto; resize:vertical }
:is(input,select,textarea):disabled { background:var(--ui-toolbar); color:var(--ui-muted) }
.checks { display:flex; flex-wrap:wrap; gap:6px 12px; align-items:center; margin:7px 0 }
.checks label { display:flex; gap:4px; align-items:center; cursor:pointer }
.checks input { margin:0 }
.week { justify-content:space-between; gap:4px }
p { color:var(--ui-muted); margin:9px }
fieldset p { margin:6px 0 0 }
@media (max-width:400px) {
  .week label { flex-direction:column-reverse; flex:1 }
  .metric { grid-template-columns:minmax(0,1fr) 23% 32%; gap:4px }
  .filters { grid-template-columns:minmax(0,1fr) }
}
</style>
