<script setup lang="ts">
import { CircleHelp, X } from '@lucide/vue'
import type { InternalApi } from 'nitropack/types'
import { chartSteps, chartRequest } from '#shared/cdrCharts'
import type { PlotSeries } from '~/lib/chart-series'

type Report = InternalApi['/api/calls/concurrent']['post']
type Point = Report['points'][number]
const { t, locale } = useUiLanguage()
const { zone, zoneLabel, formatTime } = useTimeZone()
const connection = useState<string>('connection')
useHead(() => ({ title: t('Одновременные звонки') + ' · VoIPmonitor' }))
const report = shallowRef<Report>()
const step = ref(0)
const busy = ref(false)
const error = ref('')
const help = ref(false)
const selected = ref<number>()
const hovered = ref<number>()
const metrics = { peak: 'Пик', average: 'Среднее', minimum: 'Минимум' }
const metric = ref<keyof typeof metrics>('peak')
const points = computed(() => report.value?.points ?? [])
const chosen = computed(() => selected.value == null ? undefined : points.value[selected.value])
const preview = computed(() => hovered.value == null ? chosen.value : points.value[hovered.value])
const series = computed<PlotSeries[]>(() => [{
  id: 'calls', type: 'bar', axis: 'left', colour: '#3576ca', values: points.value.map(p => p[metric.value]),
}])
const maximum = computed(() => Math.max(1, ...points.value.map(p => p[metric.value])))
const formatter = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 4 }))
function display(value: number) {
  return value > 0 && value < 0.0001 ? '< ' + formatter.value.format(0.0001) : formatter.value.format(value)
}
function stepName(seconds: number) {
  if (seconds === 86400) return t('1 день')
  if (!seconds) return t('Авто')
  return seconds >= 3600 ? seconds / 3600 + ' ' + t('ч') : seconds / 60 + ' ' + t('мин')
}
function range(p: Point) { return formatTime(p.from, true) + ' – ' + formatTime(p.to, true) }
function description(p: Point) { return range(p) + ' · ' + t(metrics[metric.value]) + ' ' + display(p[metric.value]) }
let appliedZone = ''
const controller = new AbortController()
async function apply(filters: Report['filters']) {
  error.value = ''
  const body = { ...filters, zone: zone.value, step: step.value }
  if (!chartRequest.safeParse(body).success) {
    error.value = 'Больше 180 интервалов. Увеличьте шаг или выберите «Авто».'
    return
  }
  busy.value = true
  report.value = undefined
  selected.value = hovered.value = undefined
  connection.value = 'Подключение'
  try {
    appliedZone = body.zone
    report.value = await $fetch('/api/calls/concurrent', { method: 'POST', body, signal: controller.signal })
    connection.value = 'БД на связи'
  } catch (e) {
    if (controller.signal.aborted) return
    const limit = (e as { statusCode?: number }).statusCode === 413
    connection.value = limit ? 'БД на связи' : 'БД недоступна'
    error.value = limit ? 'Слишком много моментов начала и завершения разговоров. Сократите период или уточните фильтры.'
      : 'Не удалось построить график. Повторите запрос.'
  } finally { busy.value = false }
}
watch([zone, report], ([activeZone, current]) => {
  if (current?.step === 86400 && activeZone !== appliedZone) void apply(current.filters)
})
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <section class="compact-ui vm-list concurrent">
    <header class="vm-bar">
      <h1>{{ t('Одновременные звонки') }}</h1>
      <span v-if="report" class="stamp">{{ formatTime(Date.parse(report.filters.from), true) }} – {{ formatTime(Date.parse(report.filters.to), true) }} {{ zoneLabel }}
        · {{ stepName(report.step) }} · {{ t('Плеч с разговором') }} {{ display(report.legs) }}
        {{ report.filters.number }} {{ report.filters.sip === 'all' ? '' : 'SIP ' + report.filters.sip + 'xx' }}</span>
      <button class="action help" :aria-expanded="help" @click="help = !help"><CircleHelp :size="14" />{{ t('Как читать') }}</button>
    </header>
    <CdrReportForm :busy="busy" @apply="apply" @reset="step = 0">
      <label>{{ t('Шаг') }}
        <select v-model="step" class="control">
          <option v-for="s of [0, ...chartSteps]" :key="s" :value="s">{{ stepName(s) }}</option>
        </select>
      </label>
    </CdrReportForm>
    <div v-if="help" class="vm-bar">
      <p>{{ t('Каждое плечо CDR учитывается отдельно с момента ответа до завершения, включая разговоры, начатые раньше. Пропускаются SIP 487 и звонки без положительной длительности разговора.') }}</p>
      <p>{{ t('Среднее взвешено по времени, включая периоды без разговоров. Первый пик — начало первого участка с максимальной нагрузкой в выбранных границах.') }}</p>
    </div>
    <p v-if="error" class="vm-bar failed" role="alert">{{ t(error) }}</p>
    <div v-if="busy" class="vm-empty" role="status">{{ t('Загрузка…') }}</div>
    <div v-else-if="report && !report.legs" class="vm-empty">{{ t('Нет разговоров в этом периоде') }}</div>
    <template v-else-if="report">
      <div class="vm-bar">
        <select v-model="metric" class="control" :aria-label="t('Показатель')">
          <option v-for="(label, key) in metrics" :key="key" :value="key">{{ t(label) }}</option>
        </select>
        <span>{{ preview ? description(preview) : t('Выберите столбец для просмотра интервала') }}</span>
        <button v-if="chosen" class="action" @click="selected = undefined"><X :size="13" />{{ t('Весь период') }}</button>
      </div>
      <CdrPlot :points="points" :series="series" :maximum="maximum" :labels="points.map(description)"
               :selected="selected" @preview="hovered = $event" @pin="selected = selected === $event ? undefined : $event" />
      <div :key="selected" class="vm-scroll">
        <table :aria-label="t('Интервалы')">
          <thead><tr>
            <th>{{ t('Интервалы') }} · {{ zoneLabel }}</th>
            <th>{{ t('Минимум') }}</th><th>{{ t('Среднее') }}</th><th>{{ t('Пик') }}</th>
            <th>{{ t('Первый пик') }} · {{ zoneLabel }}</th>
          </tr></thead>
          <tbody>
            <tr v-for="p in [report, ...(chosen ? [chosen] : points)]" :key="'from' in p ? p.from : 'all'"
                :class="{ total: !('from' in p) }">
              <td>{{ 'from' in p ? range(p) : t('Весь период') }}</td>
              <td :data-label="t('Минимум')">{{ display(p.minimum) }}</td>
              <td :data-label="t('Среднее')">{{ display(p.average) }}</td>
              <td :data-label="t('Пик')">{{ display(p.peak) }}</td>
              <td :data-label="t('Первый пик')">{{ p.peakAt == null ? '—' : formatTime(p.peakAt, true) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>

<style scoped>
.concurrent { overflow:auto }
.concurrent .vm-scroll { min-height:150px }
.concurrent .control { width:auto }
.concurrent .failed { color:#bb3447 }
label { display:flex; align-items:center; gap:5px }
.help { margin-left:auto }
.stamp { overflow-wrap:anywhere }
.total { font-weight:600; background:var(--ui-toolbar) }
th, td { text-align:right }
th:first-child, td:first-child { text-align:left; width:34% }
th:last-child { width:24% }
@container (max-width:890px) {
  .stamp { order:1; flex-basis:100% }
  .concurrent td:first-child { width:auto; grid-column:1/-1 }
  .concurrent td[data-label] { grid-template-columns:104px 1fr }
  td[data-label]::before { text-align:left }
}
</style>
