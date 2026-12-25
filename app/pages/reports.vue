<script setup lang="ts">
import { CalendarClock, Download, FileChartColumn } from '@lucide/vue'
import { reportCsv, reportTable, reportTabs, type ReportFilters, type ReportResult, type ReportRow, type ReportTab } from '#shared/reports'
import type { NativeReportView } from '#shared/nativeReports'
import { chartStep } from '#shared/cdrCharts'
import { defaultQuery, viewFragment } from '#shared/cdrLinks'

const { t, language, locale } = useUiLanguage()
const { zone, zoneLabel, formatTime } = useTimeZone()
const connection = useState<string>('connection')
useHead(() => ({ title: t('Отчёты') + ' · VoIPmonitor' }))
const manual = shallowRef<ReportResult>()
const { identity, can } = useAccess()
const actions = identity.value?.nativeActions
const allowManual = !!actions?.manualReport
const nativeViews: NativeReportView[] = []
if (!identity.value?.numberMask && actions?.reportDefinitions) nativeViews.push('definitions')
if (!identity.value?.numberMask && actions?.sentReports) nativeViews.push('sent')
const selected = ref<NativeReportView | undefined>(allowManual ? undefined : nativeViews[0])
const manualStatus = ref('Подключение')
watchEffect(() => { if (!selected.value) connection.value = manualStatus.value })
// The manual form submits on mount. Keep its filters after the first visit.
const manualVisited = ref(allowManual)
const current = computed(() => selected.value ? undefined : manual.value)
const tab = ref<ReportTab>('calls')
const table = computed(() => current.value && reportTable(current.value, tab.value, language.value))
const timed = computed(() => tab.value === 'trends' || tab.value === 'quality')
const format = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: tab.value === 'quality' ? 3 : 2 }))
const display = (cell: string | number | null) => cell == null ? '—' : typeof cell === 'string' ? cell : format.value.format(cell)
const busy = ref(false)
const onlyConnected = ref(true)
const onlyCdrWithRtp = ref(true)
function resetConditions() {
  onlyConnected.value = onlyCdrWithRtp.value = true
}
function submit(filters: ReportFilters) {
  void apply({ ...filters, onlyConnected: onlyConnected.value ? '1' : undefined,
    onlyCdrWithRtp: onlyCdrWithRtp.value ? '1' : undefined })
}
const error = ref('')
const csvError = ref(false)
const scroll = ref<HTMLElement>()
watch([tab, current], () => {
  csvError.value = false
  if (scroll.value) scroll.value.scrollTop = 0
})
let appliedZone = ''
const controller = new AbortController()
async function apply(filters: ReportFilters) {
  busy.value = true
  manual.value = undefined
  error.value = ''
  manualStatus.value = 'Подключение'
  try {
    appliedZone = zone.value
    manual.value = await $fetch('/api/reports', { method: 'POST', body: { ...filters, zone: zone.value }, signal: controller.signal })
    manualStatus.value = 'БД на связи'
  } catch (e) {
    if (controller.signal.aborted) return
    const limit = (e as { statusCode?: number }).statusCode === 413
    manualStatus.value = limit ? 'БД на связи' : 'БД недоступна'
    error.value = limit ? 'Слишком много групп или значений. Сократите интервал или уточните фильтры.'
      : 'Не удалось сформировать отчёт. Повторите запрос.'
  } finally { busy.value = false }
}
watch([zone, manual, selected], ([activeZone, result]) => {
  if (!result || selected.value || activeZone === appliedZone) return
  const { from, to } = result.filters
  if (chartStep(from, to, 0) === 86400) void apply(result.filters)
})
onBeforeUnmount(() => controller.abort())
function link(row: ReportRow) {
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19) + 'Z'
  return '/calls' + viewFragment({ ...defaultQuery, hours: undefined, ...current.value!.filters,
    from: iso(row.from), to: iso(row.to), ...row.terms }, [])
}
function download() {
  const report = current.value
  if (!report) return
  csvError.value = false
  try {
    const blob = new Blob([reportCsv(report, tab.value, language.value, zone.value)], { type: 'text/csv;charset=utf-8' })
    const anchor = document.createElement('a')
    anchor.href = URL.createObjectURL(blob)
    anchor.download = 'voipmonitor-' + tab.value + '-' + report.filters.from.replace(/[-:]/g, '') + '-' + language.value + '.csv'
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(anchor.href), 30000)
  } catch { csvError.value = true }
}
</script>

<template>
  <section class="compact-ui vm-list reports">
    <header class="vm-bar">
      <h1>{{ t('Отчёты') }}</h1>
      <button v-if="allowManual" class="action" :class="{ primary: !selected }" :aria-pressed="!selected"
        @click="manualVisited = true; selected = undefined">
        <FileChartColumn :size="14" />{{ t('Ручной отчёт') }}
      </button>
      <button v-for="view in nativeViews" :key="view" class="action" :class="{ primary: selected === view }"
        :aria-pressed="selected === view" @click="selected = view">
        <CalendarClock :size="14" />{{ t(view === 'sent' ? 'Отправленные отчёты' : 'Настроенные отчёты') }}
      </button>
    </header>
    <NativeReportList v-if="selected" :key="selected" :view="selected" />
    <div v-if="manualVisited" v-show="!selected">
      <CdrReportForm :busy="busy" @apply="submit" @reset="resetConditions">
        <label class="condition"><input v-model="onlyConnected" type="checkbox">{{ t('Только с соединением') }}</label>
        <label class="condition"><input v-model="onlyCdrWithRtp" type="checkbox">{{ t('Только CDR с RTP') }}</label>
      </CdrReportForm>
      <p v-if="error" class="vm-bar failed" role="alert">{{ t(error) }}</p>
      <p v-if="busy" class="vm-empty" role="status">{{ t('Загрузка…') }}</p>
    </div>
    <template v-if="current && table">
      <div class="vm-bar info">
        <strong v-if="current.grouped">{{ current.grouped.definition.description }}</strong>
        <b>{{ formatTime(Date.parse(current.filters.from), true) }} – {{ formatTime(Date.parse(current.filters.to), true) }} {{ zoneLabel }}</b>
        {{ current.filters.number }} {{ current.filters.sip === 'all' ? '' : 'SIP ' + current.filters.sip + 'xx' }}
        <span v-if="current.filters.onlyConnected">{{ t('Только с соединением') }}</span>
        <span v-if="current.filters.onlyCdrWithRtp">{{ t('Только CDR с RTP') }}</span>
        <span>{{ t('Сформирован') }} {{ formatTime(current.generated, true) }}</span>
        <span>CDR <b>{{ display(current.total.calls) }}</b></span>
        <span>{{ t('Отвечено') }} <b>{{ display(current.total.answered) }}</b></span>
      </div>
      <div class="vm-bar tabs">
        <button v-for="(label, key) of reportTabs" :key="key" class="action" :class="{ primary: tab === key }"
          :aria-pressed="tab === key" @click="tab = key">{{ t(label) }}</button>
        <button class="action csv" :title="t('Скачать текущую вкладку')" @click="download">
          <Download :size="14" />{{ t('Скачать CSV') }}
        </button>
      </div>
      <p v-if="csvError" class="vm-bar failed" role="alert">{{ t('Не удалось выгрузить CSV. Повторите попытку.') }}</p>
      <p v-if="tab === 'issues'" class="vm-bar">
        {{ t('Один звонок может попасть в несколько строк. SIP 401 и 407 доступны в разделе звонков. Пороги RTP применяются к каждому потоку отдельно.') }}
      </p>
      <p v-if="tab === 'quality' && current.unknown" class="vm-bar">{{ t('Без направления') }} · {{ display(current.unknown) }}</p>
      <div ref="scroll" class="vm-scroll">
        <div v-if="!current.total.calls" class="vm-empty">{{ t('Звонков не найдено') }}</div>
        <table v-else :aria-label="t(reportTabs[tab])">
          <thead><tr>
            <template v-if="timed"><th class="stamp">{{ t('С') }}</th><th class="stamp">{{ t('До') }}</th></template>
            <th v-for="label in table.columns" :key="label">{{ label }}</th>
          </tr></thead>
          <tbody>
            <tr v-for="(row, index) in table.rows" :key="index" :class="{ total: row.total }">
              <template v-if="timed">
                <td :data-label="t('С')">{{ row.total ? t('Итого') : formatTime(row.from, true) }}</td>
                <td :data-label="t('До')">{{ row.total ? '—' : formatTime(row.to, true) }}</td>
              </template>
              <td v-for="(cell, i) of row.values" :key="i" :data-label="table.columns[i]">
                <a v-if="i === table.countIndex && cell && can('calls')" :href="link(row)" target="_blank" rel="noopener"
                  :title="t('Открыть CDR в новой вкладке')">{{ display(cell) }} ↗</a>
                <span v-else :class="tab === 'calls' && !current.grouped && !i ? sipClass(Number(cell)) : ''">{{ display(cell) }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>

<style scoped>
.reports { overflow: auto }
.condition { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; cursor: pointer }
.condition input { accent-color: #155ba8 }
.reports .vm-scroll { min-height: 150px }
.info strong { overflow-wrap: anywhere }
.info b { color: #233d60 }
.csv { margin-left: auto }
.reports .failed { color: #b82f43 }
.reports :is(th,td) { text-align: right }
.reports .stamp { width: 155px }
.reports :is(th,td):first-child { text-align: left }
.reports tbody .total { background: var(--ui-toolbar); font-weight: 650 }
a { color: #155ba8; font-weight: 600 }
a:hover { text-decoration: underline }
@container (max-width: 890px) {
  .reports tbody tr { grid-template-columns: repeat(auto-fit, minmax(140px,1fr)) }
  .reports td[data-label] { grid-column: auto; grid-template-columns: auto 1fr; text-align: right; min-width: 0 }
  td[data-label]::before { text-align: left }
  .reports td[data-label]:first-child { grid-column: 1 / -1 }
}
</style>
