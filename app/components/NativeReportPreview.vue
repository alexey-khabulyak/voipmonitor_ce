<script setup lang="ts">
import { X } from '@lucide/vue'
import { summaryGroupLabels } from '#shared/nativeReportSummary'
import { byTime, metricDecimals, metricHeadings as labels, type ReportPreview, type PreviewMetric } from '#shared/nativeReportPreview'

const props=defineProps<{ report:{id:number,name:string|null} }>()
const emit=defineEmits<{close:[]}>()
const { t,locale }=useUiLanguage()
const dialog=ref<HTMLDialogElement>()
const {data,status,error}=useFetch<ReportPreview>('/api/native-report-preview',{
  query:{id:props.report.id},server:false,retry:0,cache:'no-store',
})
const domain=computed(()=>data.value?.group==='caller_number_domain' || data.value?.group==='called_number_domain')
const heading=computed(()=>{
  const group=data.value?.group
  if (!group) return ''
  if (domain.value) return t(group==='caller_number_domain' ? 'Номер A' : 'Номер B')
  const label=t(summaryGroupLabels[group]!)
  return byTime(group) ? label+' · UTC' : label
})
const headings:Record<string,string>={"Connected":"Соединённые","Total":"Всего","Errors":"Ошибки","Errors (%)":"Ошибки, %","Parameter":"Параметр","Condition":"Условие","Worst":"Худшее значение","Count":"Количество","Flags":"Флаги","Call start (UTC)":"Начало звонка (UTC)","Duration":"Длительность","Codec":"Кодек","From":"Номер A","To":"Номер B","RTCP loss":"Потери RTCP","Jitter":"Джиттер","One-way audio":"Односторонний звук","Missing RTP":"Нет RTP","Incidents":"Инциденты","Alert description":"Описание оповещения","Occurrences":"Срабатывания","Day":"День","Time":"Время","Concurrent calls":"Одновременные звонки"}
function format(metric:PreviewMetric,value?:number|null) {
  if (value==null) return '—'
  const digits=metricDecimals[metric]
  return value.toLocaleString(locale.value,{minimumFractionDigits:digits,maximumFractionDigits:digits,useGrouping:false})
}
onMounted(()=>dialog.value?.showModal())
</script>

<template>
  <dialog ref="dialog" class="preview" aria-labelledby="preview-title" @cancel.prevent="emit('close')">
    <header>
      <strong id="preview-title">{{ t('Предпросмотр отчёта') }} · {{ report.name || report.id }}</strong>
      <button class="action" :aria-label="t('Закрыть')" @click="emit('close')"><X :size="15" /></button>
    </header>
    <p v-if="status==='error'" role="alert">{{ t(error?.statusCode===422
      ? 'Проверьте параметры отчёта. Если в сводке больше 10 000 строк, сократите период.'
      : 'Предпросмотр недоступен. Обновите список и проверьте права.') }}</p>
    <p v-else-if="!data || status!=='success'" role="status">{{ t('Загрузка…') }}</p>
    <template v-else>
      <p class="period">{{ data.from }}<template v-if="data.from!==data.through"> — {{ data.through }}</template> · {{ data.zone }}</p>
      <p v-if="!data.rows.length && !data.images?.length && !data.tables?.some(table=>table.lines.length)" role="status">{{ t('За выбранный период в отчёте нет данных.') }}</p>
      <div v-else class="body">
        <p v-if="data.note" class="note">{{ data.note }}</p>
        <img v-for="(plot,idx) in data.images" :key="idx" class="plot" :alt="plot.name" :src="'data:image/png;base64,'+plot.png">
        <div v-if="data.rows.length || data.tables?.length" class="grid-scroll">
          <table v-for="(table,index) in data.tables" :key="index">
            <thead><tr><th v-for="(cell,j) in table.headings" :key="j" scope="col">{{ t(headings[cell] ?? cell) }}</th></tr></thead>
            <tbody><tr v-for="(line,i) in table.lines" :key="i">
              <td v-for="(cell,k) in line" :key="k">{{ table.headings[k]==='Parameter' ? t(headings[cell] ?? cell) : cell || '—' }}</td>
            </tr></tbody>
          </table>
          <table v-if="!data.tables" :aria-label="t('Сводка CDR')">
            <thead><tr>
              <th scope="col">{{ heading }}<span v-if="domain" class="inline-domain"> / {{ t('Домен') }}</span></th>
              <th v-if="domain" scope="col" class="domain">{{ t('Домен') }}</th>
              <th scope="col">{{ t('Всего CDR') }}</th>
              <th v-for="key in data.metrics" :key="key" scope="col">{{ t(labels[key]) }}</th>
            </tr></thead>
            <tbody><tr v-for="(row,i) in data.rows" :key="i">
              <th scope="row">
                {{ row.label || (data.group==='lastSIPresponse' ? t('000 нет ответа') : '—') }}
                <span v-if="domain" class="inline-domain">{{ row.domain || '—' }}</span>
              </th>
              <td v-if="domain" class="domain">{{ row.domain || '—' }}</td>
              <td>{{ row.count }}</td>
              <td v-for="key in data.metrics" :key="key">{{ format(key,row[key]) }}</td>
            </tr></tbody>
          </table>
        </div>
      </div>
    </template>
    <footer><button class="action" @click="emit('close')">{{ t('Закрыть') }}</button></footer>
  </dialog>
</template>

<style scoped>
.preview { padding: 0; width: min(810px,96vw); max-width: 96vw; max-height: 92dvh; margin: auto; border: 1px solid var(--ui-line); color: inherit; border-radius: 5px; box-shadow: 0 10px 40px #10274933; font-size: 12px }
.preview[open] { display: flex; flex-direction: column }
.preview::backdrop { background: #15294340 }
header, footer { flex: none; display: flex; align-items: center; gap: 6px; padding: 6px 9px; background: var(--ui-toolbar) }
header { justify-content: space-between; border-bottom: 1px solid var(--ui-line) }
strong { overflow: hidden; white-space: nowrap; text-overflow: ellipsis }
footer { justify-content: flex-end; border-top: 1px solid var(--ui-line) }
p { margin: 9px; color: var(--ui-muted); overflow-wrap: anywhere }
[role=alert] { color: #b82f43 }
.body { overflow: auto; min-height: 0 }
.note { white-space: pre-wrap; margin-top: 0 }
.plot { max-width: 100%; height: auto; margin: 0 auto; display: block }
.grid-scroll { overflow: auto; max-height: 64dvh }
table { width: 100%; border-spacing: 0; font-size: 12px; font-variant-numeric: tabular-nums }
th, td { padding: 5px 9px; border-top: 1px solid var(--ui-line); text-align: right; white-space: nowrap }
th:first-child, .domain { text-align: left }
.domain { overflow-wrap: anywhere; white-space: normal; min-width: 90px }
.inline-domain { display: none }
thead th { position: sticky; top: 0; background: var(--ui-toolbar) }
tbody th { font-weight: normal; white-space: normal; overflow-wrap: anywhere; min-width: 100px }
tbody tr:hover { background: #edf5ff }
@media (max-width: 520px) {
  .domain { display: none }
  thead .inline-domain { display: inline }
  tbody .inline-domain { display: block; color: var(--ui-muted) }
  th, td { padding: 5px 4px; font-size: 11px }
  thead th { white-space: normal; min-width: 28px }
  tbody th { min-width: 77px }
}
</style>
