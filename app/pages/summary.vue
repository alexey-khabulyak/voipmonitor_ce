<script setup lang="ts">
import { ChevronLeft, ChevronRight, CircleHelp } from '@lucide/vue'
import type { InternalApi } from 'nitropack/types'
import { dimensions, isGroupDimension, summaryLabels, summaryValue, type Dimension } from '#shared/cdrSummary'
import { defaultQuery, viewFragment } from '#shared/cdrLinks'

type Report = InternalApi['/api/calls/statistics']['post']
type Row = Report['total']
const { t, locale } = useUiLanguage()
const { zoneLabel, formatTime } = useTimeZone()
const connection = useState<string>('connection')
useHead(() => ({ title: t('Сводка CDR') + ' · VoIPmonitor' }))
const { can } = useAccess()
const availableDimensions = computed(() => dimensions.filter(key => !isGroupDimension(key) || can('directories')))
const dimension = ref<Dimension>('summarySip')
const report = shallowRef<Report>()
const busy = ref(false)
const error = ref('')
const help = ref(false)
const percentiles = ref(false)
const page = ref(1)
const scroll = ref<HTMLElement>()
const pageSize = 25
const pages = computed(() => Math.ceil((report.value?.rows.length ?? 0) / pageSize))
const format = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 }))
const display = (n: number | null) => n == null ? '—' : format.value.format(n)
const columns = {
  calls: 'Попытки', answered: 'Отвечено', minutes: 'Разговор, мин', asr: 'ASR, %', acd: 'ACD, с',
  pdd: 'PDD, с', ner: 'NER, %', seer: 'SEER, %',
  talk50: 'Разг. P50', talk90: 'Разг. P90', talk95: 'Разг. P95', delays: 'Замеры PDD',
  pdd50: 'PDD P50', pdd90: 'PDD P90', pdd95: 'PDD P95',
} as const
type Metric = keyof typeof columns
const metrics = computed<Metric[]>(() => percentiles.value
  ? ['answered', 'talk50', 'talk90', 'talk95', 'delays', 'pdd50', 'pdd90', 'pdd95']
  : ['calls', 'answered', 'minutes', 'asr', 'acd', 'pdd', 'ner', 'seer'])
const sort = ref<Metric>('calls')
const ascending = ref(false)
const rows = computed(() => {
  if (!report.value) return []
  const start = (page.value - 1) * pageSize
  const sorted = [...report.value.rows].sort((a, b) => {
    const x = a[sort.value], y = b[sort.value]
    if (x == null || y == null) return Number(x == null) - Number(y == null)
    return (ascending.value ? x - y : y - x) || a.value.localeCompare(b.value, 'en', { numeric: true })
  })
  return [report.value.total, ...sorted.slice(start, start + pageSize)]
})
function order(key: Metric) {
  ascending.value = sort.value === key && !ascending.value
  sort.value = key
  page.value = 1
}
watch(percentiles, () => order(percentiles.value ? 'answered' : 'calls'))
watch([rows, help], () => { if (scroll.value) scroll.value.scrollTop = 0 })
function name(row: Row) {
  return row.value ? summaryValue(report.value!.dimension, row.value, t) : t('Итого')
}
function details(row: Row, key: Metric) {
  const ratio = (a: number, b: number) => display(a) + ' / ' + display(b)
  if (key === 'asr') return ratio(row.answered, row.calls)
  if (key === 'ner') return ratio(row.network, row.calls)
  if (key === 'seer') return ratio(row.established, row.eligible)
  if (key === 'pdd') return t('Замеры PDD') + ' · ' + display(row.delays)
  return display(row[key])
}
function link(row: Row) {
  const { dimension, filters: applied } = report.value!
  const group = row.value ? { [dimension]: row.value } : {}
  return '/calls' + viewFragment({ ...defaultQuery, hours: undefined, ...applied, ...group }, [])
}

const controller = new AbortController()
async function apply(filters: Report['filters']) {
  error.value = ''
  busy.value = true
  report.value = undefined
  connection.value = 'Подключение'
  try {
    report.value = await $fetch('/api/calls/statistics', {
      method: 'POST', body: { ...filters, dimension: dimension.value }, signal: controller.signal,
    })
    page.value = 1
    connection.value = 'БД на связи'
  } catch (e) {
    if (controller.signal.aborted) return
    const limit = (e as { statusCode?: number }).statusCode === 413
    connection.value = limit ? 'БД на связи' : 'БД недоступна'
    error.value = limit ? 'Слишком много групп или значений. Сократите интервал или уточните фильтры.'
      : 'Не удалось получить сводку CDR. Повторите запрос.'
  } finally { busy.value = false }
}
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <section class="compact-ui vm-list summary">
    <header class="vm-bar">
      <h1>{{ t('Сводка CDR') }}</h1>
      <span v-if="report" class="range">
        {{ formatTime(Date.parse(report.filters.from), true) }} – {{ formatTime(Date.parse(report.filters.to), true) }} {{ zoneLabel }}
        {{ report.filters.number }} {{ report.filters.sip === 'all' ? '' : 'SIP ' + report.filters.sip + 'xx' }}
      </span>
      <button class="action help" :aria-expanded="help" @click="help = !help"><CircleHelp :size="14" />{{ t('Формулы') }}</button>
    </header>
    <CdrReportForm :busy="busy" @apply="apply" @reset="dimension = 'summarySip'">
      <label>{{ t('Группировка') }}
        <select v-model="dimension" class="control">
          <option v-for="key in availableDimensions" :key="key" :value="key">{{ t(summaryLabels[key]) }}</option>
        </select>
      </label>
    </CdrReportForm>
    <div class="vm-bar">
      <button class="action" :class="{ primary: !percentiles }" :aria-pressed="!percentiles" @click="percentiles = false">{{ t('Показатели') }}</button>
      <button class="action" :class="{ primary: percentiles }" :aria-pressed="percentiles" @click="percentiles = true">{{ t('Перцентили, с') }}</button>
      <span v-if="report">{{ t('Групп') }} {{ display(report.rows.length) }}</span>
      <div v-if="pages > 1" class="paging">
        <button class="action" :disabled="page === 1" :aria-label="t('Назад')" @click="page--"><ChevronLeft :size="14" /></button>
        {{ page }} / {{ pages }}
        <button class="action" :disabled="page === pages" :aria-label="t('Далее')" @click="page++"><ChevronRight :size="14" /></button>
      </div>
    </div>
    <p v-if="error" class="vm-bar failed" role="alert">{{ t(error) }}</p>
    <div ref="scroll" class="vm-scroll" :aria-busy="busy">
      <div v-if="help" class="formulas">
        <p>{{ t('Одна попытка — одна строка CDR, включая 401 и 407. Нажмите на группу, чтобы открыть звонки.') }}</p>
        <p>{{ t('ASR — доля отвеченных. ACD — среднее время разговора. Ответ учитывается даже при нулевой длительности разговора.') }}</p>
        <p>{{ t('PDD — среднее время до первого прогресса вызова по известным значениям, включая ноль.') }}</p>
        <p>{{ t('NER — доля попыток с ответом абонента или кодом 2xx, 3xx, 4xx, 600, 603, 604, 607, 608.') }}</p>
        <p>{{ t('SEER — число ответов 200, 480, 486, 600, 603, делённое на число попыток без 3xx.') }}</p>
        <p>{{ t('P50, P90 и P95 — значения на округлённой вверх позиции в упорядоченной выборке. Пропуски исключены. Прочерк означает отсутствие данных.') }}</p>
      </div>
      <div v-if="busy" class="vm-empty" role="status">{{ t('Загрузка…') }}</div>
      <div v-else-if="report && !report.rows.length" class="vm-empty">{{ t('Звонков не найдено') }}</div>
      <table v-else-if="report" :aria-label="t('Сводка CDR')">
        <thead><tr>
          <th>{{ t(summaryLabels[report.dimension]) }}</th>
          <th v-for="key of metrics" :key="key" :aria-sort="sort !== key ? 'none' : ascending ? 'ascending' : 'descending'">
            <button @click="order(key)">{{ t(columns[key]) }}<span v-if="sort === key">{{ ascending ? ' ↑' : ' ↓' }}</span></button>
          </th>
        </tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.value" :class="{ total: !row.value }">
            <td><CdrJournalLink :href="link(row)" :link-title="t('Открыть CDR') + ' · ' + name(row)"
              :class="report.dimension === 'summarySip' ? sipClass(Number(row.value)) : ''">{{ name(row) }}</CdrJournalLink></td>
            <td v-for="key of metrics" :key="key" :data-label="t(columns[key])" :title="details(row, key)">{{ display(row[key]) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.summary { overflow: auto; font-variant-numeric: tabular-nums }
.summary .vm-scroll { min-height: 135px }
.range { overflow-wrap: anywhere }
.summary .control { width: auto }
.summary .failed { color: #bb3447 }
.summary label { font-size: 12px }
.help, .paging { margin-left: auto }
.paging, label { display: flex; align-items: center; gap: 5px }
.formulas { padding: 7px 10px; line-height: 1.65; color: var(--ui-label); border-bottom: 1px solid var(--ui-line) }
table { width: 100% }
.summary :is(th,td) { text-align: right; white-space: nowrap; padding-inline: 5px }
.summary :is(th,td):first-child { width: 16%; text-align: left; padding-left: 9px }
th button { width: 100%; text-align: right; cursor: pointer }
th button:hover, a:hover { text-decoration: underline }
a { color: #155ba8; font-weight: 600 }
.total { font-weight: 650; background: var(--ui-toolbar) }
tbody tr:hover { background: #edf5ff }
@container (min-width: 891px) {
  .summary td { height: 23px }
  .total td { position: sticky; top: 26px; background: var(--ui-toolbar) }
}
@container (max-width: 890px) {
  .range { order: 1; flex-basis: 100% }
  .summary tbody tr { grid-template-columns: repeat(auto-fit, minmax(136px, 1fr)); gap: 2px 12px }
  .summary td:first-child { width: auto; grid-column: 1/-1; white-space: normal; padding: 0 }
  .summary td[data-label] { grid-column: auto; grid-template-columns: auto 1fr; text-align: right; padding: 0 }
  td[data-label]::before { text-align: left }
  .summary td { white-space: normal }
}
</style>
