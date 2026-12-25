<script setup lang="ts">
import { CircleHelp, RotateCcw, X } from '@lucide/vue'
import type { InternalApi } from 'nitropack/types'
import type { CdrSearch } from '#shared/cdrSearch'
import { journalSelection, chartSteps, chartStep, cdrChartRequest, groupKey, type ChartIpGroups, type SeriesFilter } from '#shared/cdrCharts'
import { chartPreferences, chartRequestStep, defaultChartView, isDefaultChartView, metricLabel, metricNames } from '~/lib/chart-preferences'
import type { ChartTemplate } from '~/lib/chart-templates'
import { axisMaximum, chartLines, comparisonGroups, isRtpMetric, seriesLabel, type ChartSeries } from '~/lib/chart-series'
import { directions, rtpSides } from '#shared/rtp'
import { defaultQuery, viewFragment } from '#shared/cdrLinks'

type Report = InternalApi['/api/calls/charts']['post']
type Point = Report['points'][number]
const { t, locale } = useUiLanguage()
const { zone, zoneLabel, formatTime } = useTimeZone()
const connection = useState<string>('connection')
useHead(() => ({ title: t('Графики и RTP') + ' · VoIPmonitor' }))
provideIpAliases()
const report = shallowRef<Report>()
const { identity, can } = useAccess()
const { groups, load: loadGroups, failed: groupFailure, loading: groupLoading, groupLabel, native: nativeGroups } = useDirectoryOptions()
const ipGroups = computed(() => groups.value.filter(group => group.kind === 'ip'))
const sides = { sourceGroup: 'Группа IP A', destinationGroup: 'Группа IP B' } as const
const searching = ref(false)
const advanced = ref<CdrSearch>()
function setAdvanced(values: CdrSearch) {
  const { sourceGroup, destinationGroup, ...extra } = values
  restoreGroups({ sourceGroup, destinationGroup })
  advanced.value = Object.keys(extra).length ? extra : undefined
  searching.value = false
  templates.value?.clearSelection()
  form.value?.apply()
}
const selectedGroups = reactive({ sourceGroup: '', destinationGroup: '' })
const groupFilters = computed<ChartIpGroups>(() => ({
  sourceGroup: selectedGroups.sourceGroup || undefined,
  destinationGroup: selectedGroups.destinationGroup || undefined,
}))
function restoreGroups(filters: ChartIpGroups = {}) {
  selectedGroups.sourceGroup = filters.sourceGroup ?? ''
  selectedGroups.destinationGroup = filters.destinationGroup ?? ''
}
onMounted(loadGroups)
const preferences = chartPreferences(identity.value?.id)
const storageError = ref(false)
const view = reactive({ ...defaultChartView })
try { Object.assign(view, preferences.read()) } catch { storageError.value = true }
watch(view, () => {
  try { preferences.write(view); storageError.value = false }
  catch { storageError.value = true }
})
const step = ref(view.step)
const form = useTemplateRef('form')
const templates = useTemplateRef('templates')
const rows = shallowRef<ChartSeries[]>([{ metric: view.metric, axis: 'left' }])
const comparing = computed(() => rows.value.length > 1)
const customSeries = computed(() => {
  const first = rows.value[0]!
  return comparing.value || !!first.groups || !!first.names || !!first.colours || !!first.markers || (first.type ?? 'bar') !== 'bar'
})
const hidden = reactive(new Set<string>())
const overlap = computed(() => rows.value.some(row => ['minimum', 'average', 'peak', 'immediate'].includes(String(row.metric))))
function editRows(next: ChartSeries[]) {
  rows.value = next
  view.metric = next[0]!.metric
  configurationChanged()
  const current = report.value
  if (current && ((overlap.value && !current.overlap) || next.some(row => row.groups && !current.series[groupKey(row.groups)]))) {
    void apply(current.filters, true)
  }
}
function configurationChanged() {
  templates.value?.clearSelection()
  for (const id of hidden) {
    if (!showLegend.value || !lines.value.some(line => line.id === id)) hidden.delete(id)
  }
}
function toggle(id: string) {
  if (!hidden.delete(id)) hidden.add(id)
}
function currentTemplate() {
  const filters = form.value?.snapshot()
  if (filters) return { filters: { ...filters, ...groupFilters.value, advanced: advanced.value }, view: { ...view, step: step.value },
    series: customSeries.value ? rows.value : undefined }
}
function applyTemplate(item: ChartTemplate) {
  const { step: requested, ...display } = item.view
  Object.assign(view, display)
  rows.value = item.series ?? [{ metric: view.metric, axis: 'left' }]
  hidden.clear()
  step.value = requested
  restoreGroups(item.filters)
  advanced.value = item.filters.advanced
  form.value?.restore(item.filters)
}
const fallback = ref(false)
const busy = ref(false)
const error = ref('')
const help = ref(false)
const selected = ref<number>()
const hovered = ref<number>()
const activeSides = computed(() => rtpSides.filter(side => view[side]))
const quality = computed(() => rows.value.some(row => isRtpMetric(row.metric)))
const numberFormat = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 3 }))
const display = (n: number | null) => n == null ? '—' :
  n > 0 && n < 0.01 ? n.toLocaleString(locale.value, { maximumFractionDigits: 6 }) : numberFormat.value.format(n)
function stepName(seconds: number) {
  if (seconds === 86400) return t('1 день')
  if (!seconds) return t('Авто')
  return seconds >= 3600 ? seconds / 3600 + ' ' + t('ч') : seconds / 60 + ' ' + t('мин')
}
const points = computed(() => report.value?.points ?? [])
const codecs = computed(() => [...new Set(points.value.flatMap(p => Object.keys(p.codecs).map(Number)))].sort((a, b) => a - b))
const sipCodes = computed(() => [...new Set(points.value.flatMap(p => Object.keys(p.responses).map(Number)))].sort((a, b) => a - b))
const total = computed(() => points.value.reduce((sum, p) => sum + p.calls, 0))
const hasCalls = computed(() => !!total.value || (overlap.value && points.value.some(point => point.peak > 0)))
const chosen = computed(() => selected.value == null ? undefined : points.value[selected.value])
const preview = computed(() => hovered.value ?? selected.value)
const scope = computed(() => chosen.value ?? report.value?.all)
function provider(groups?: SeriesFilter) {
  if (!groups) return ''
  return [groups.sourceGroup && 'A · ' + groupLabel('sourceGroup', groups.sourceGroup),
    groups.destinationGroup && 'B · ' + groupLabel('destinationGroup', groups.destinationGroup), groups.headerRule].filter(Boolean).join(' / ')
}
const lines = computed(() => chartLines(rows.value, view, points.value, report.value?.series).map(line => {
  const group = provider(line.groups)
  const label = seriesLabel(line, t)
  const title = group && !line.name ? label.title + ' · ' + group : label.title
  return { ...line, ...label, title, label: title + label.suffix, group,
    axisLabel: t(line.axis === 'right' ? 'Правая ось' : 'Левая ось') }
}))
const showLegend = computed(() => comparing.value || lines.value.some(line => line.name || line.groups))
const visible = computed(() => lines.value.filter(line => !hidden.has(line.id)))
const maximum = computed(() => axisMaximum(visible.value, 'left'))
const rightMaximum = computed(() => axisMaximum(visible.value, 'right'))
const hasData = computed(() => visible.value.some(line => line.values.some(v => v != null)))
function range(p: Point) { return formatTime(p.from, true) + ' – ' + formatTime(p.to, true) }
const labels = computed(() => points.value.map((p, index) => range(p) + ' · ' +
  visible.value.map(line => line.label + ' ' + display(line.values[index] ?? null)).join(' · ')))
const readout = computed(() => {
  const index = preview.value
  if (index == null || !points.value[index]) return t('Выберите интервал на графике')
  return showLegend.value ? range(points.value[index]) : labels.value[index]
})
function pin(index: number) {
  selected.value = index === selected.value ? undefined : index
}
function journal(point: Point) {
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19) + 'Z'
  return { ...report.value!.filters, from: iso(point.from), to: iso(point.to) }
}
function link(point: Point) {
  return '/calls' + viewFragment({ ...defaultQuery, hours: undefined, ...journalSelection(journal(point)) }, [])
}
const tabs = { time: 'Интервалы', ip: 'RTP по IP', distribution: 'Распределение' }
const tab = ref<keyof typeof tabs>('time')
let appliedZone = ''
const controller = new AbortController()
function resetView() {
  templates.value?.clearSelection()
  Object.assign(view, defaultChartView)
  rows.value = [{ metric: view.metric, axis: 'left' }]
  hidden.clear()
  step.value = 0
  fallback.value = false
  const current = report.value
  if (!current) return
  error.value = ''
  const { from, to } = current.filters
  if (current.step !== chartStep(from, to, 0)) void apply(current.filters)
}
async function apply(filters: Report['filters'], refreshSeries = false) {
  error.value = ''
  const requested = refreshSeries ? view.step : step.value
  const comparisons = comparisonGroups(rows.value)
  const parsed = cdrChartRequest.safeParse({
    ...filters, zone: zone.value, comparisons, overlap: overlap.value || undefined, step: chartRequestStep(filters.from, filters.to, requested, view.step),
  })
  if (!parsed.success) {
    error.value = 'Больше 180 интервалов. Увеличьте шаг или выберите «Авто».'
    return
  }
  busy.value = true
  fallback.value = false
  report.value = undefined
  if (!refreshSeries) selected.value = undefined
  hovered.value = undefined
  connection.value = 'Подключение'
  try {
    appliedZone = zone.value
    const body = parsed.data
    const result = await $fetch('/api/calls/charts', { method: 'POST', body, signal: controller.signal })
    if (controller.signal.aborted) return
    report.value = result
    fallback.value = requested !== body.step
    if (!fallback.value) view.step = body.step
    connection.value = 'БД на связи'
  } catch (e) {
    if (controller.signal.aborted) return
    const status = (e as { statusCode?: number }).statusCode
    if (status === 422) {
      connection.value = 'Заголовок недоступен'
      error.value = 'Заголовок недоступен. Уберите условие или выберите другое поле.'
      return
    }
    if (status === 409 || (status === 403 && (comparisons || filters.sourceGroup || filters.destinationGroup))) {
      connection.value = 'Группа недоступна'
      error.value = 'Группа удалена или недоступна. Уберите условие или выберите другую группу.'
      if (status === 409) void loadGroups()
      return
    }
    const limit = status === 413
    connection.value = limit ? 'БД на связи' : 'БД недоступна'
    error.value = limit ? 'Слишком много групп или значений. Сократите интервал или уточните фильтры.'
      : 'Не удалось построить график. Повторите запрос.'
  } finally { busy.value = false }
}
watch([zone, report], ([activeZone, current]) => {
  if (current?.step === 86400 && activeZone !== appliedZone) {
    selected.value = undefined
    void apply(current.filters, true)
  }
})
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <section class="compact-ui vm-list charts">
    <header class="vm-bar">
      <h1>{{ t('Графики и RTP') }}</h1>
      <NuxtLink to="/concurrent">{{ t('Одновременные звонки') }}</NuxtLink>
      <span v-if="report" class="stamp">{{ formatTime(Date.parse(report.filters.from), true) }} – {{ formatTime(Date.parse(report.filters.to), true) }} {{ zoneLabel }}
        · {{ stepName(report.step) }} · {{ display(total) }} CDR {{ report.filters.number }} {{ report.filters.sip === 'all' ? '' : 'SIP ' + report.filters.sip + 'xx' }}
        <template v-for="(label, key) in sides" :key="key">
          <span v-if="report.filters[key]"> · {{ t(label) }} {{ groupLabel(key, report.filters[key]) }}</span>
        </template>
      </span>
      <button class="action help" :aria-expanded="help" @click="help = !help"><CircleHelp :size="14" />{{ t('Как читать') }}</button>
    </header>
    <ChartTemplates v-if="identity?.id" ref="templates" :busy="busy" :current="currentTemplate" @apply="applyTemplate" />
    <LazyCdrSearchDialog v-if="searching" chart :values="{ ...advanced, ...groupFilters }" @apply="setAdvanced" @close="searching = false" />
    <CdrReportForm ref="form" :busy="busy" @apply="apply({ ...$event, ...groupFilters, advanced })" @edit="templates?.clearSelection()"
                   @reset="step = view.step; restoreGroups(); advanced = undefined; templates?.clearSelection()">
      <button type="button" class="action" :class="{ primary: !!advanced }" :disabled="busy" @click="searching = true">
        {{ t('Фильтры CDR и RTP') }}{{ advanced ? ' · ' + Object.keys(advanced).length : '' }}
      </button>
      <div v-if="can('directories') || nativeGroups" class="ip-groups">
        <label v-for="(label, key) in sides" :key="key" class="ip-group">
          {{ key === 'sourceGroup' ? 'IP A' : 'IP B' }}
          <select v-model="selectedGroups[key]" class="control" :name="key" :aria-label="t(label)"
                  :title="selectedGroups[key] ? groupLabel(key, selectedGroups[key]) : t(label)"
                  :disabled="busy" @focus="groupFailure && loadGroups()">
            <option value="">{{ t(groupLoading ? 'Загрузка…' : ipGroups.length ? 'Любая' : 'Нет групп') }}</option>
            <option v-if="selectedGroups[key] && !ipGroups.some(g => g.id === selectedGroups[key])"
                    :value="selectedGroups[key]" disabled>{{ t(groupLoading ? 'Загрузка…' : 'Группа недоступна') }}</option>
            <option v-for="group in ipGroups" :key="group.id" :value="group.id">{{ group.name }}</option>
          </select>
        </label>
      </div>
      <label>{{ t('Шаг') }}
        <select v-model="step" class="control" :disabled="busy">
          <option v-for="s of [0, ...chartSteps]" :key="s" :value="s">{{ stepName(s) }}</option>
        </select>
      </label>
    </CdrReportForm>
    <p v-if="groupFailure" class="vm-bar failed" role="alert">{{ t('Не удалось загрузить справочники.') }}</p>
    <div v-if="help" class="vm-bar guide">
      <p v-if="identity?.id">{{ t('Введите имя в поле «Описание» и нажмите «Сохранить». Шаблон включает фильтры, в том числе введённый номер. Выбор из списка сразу строит график.') }}</p>
      <p>{{ t('Первый показатель и направления RTP сохраняются сразу, шаг — после успешного запроса. Для повторного сравнения сохраните ряды и оси в шаблоне.') }}</p>
      <p v-if="can('directories')">{{ t('IP A фильтрует SIP-адрес вызывающей стороны, IP B — вызываемой. Если выбраны обе группы, звонок должен подходить под оба условия.') }}</p>
      <p v-if="can('directories')">{{ t('Для сравнения провайдеров задайте группу IP в настройках ряда и добавьте тот же показатель с другой группой. Таблицы и ссылки CDR используют общие фильтры.') }}</p>
      <p>{{ t('Для сравнения добавьте ряд и выберите ось Y. Нажмите на название в легенде, чтобы скрыть или вернуть ряд. Наведите указатель на интервал для просмотра значений.') }}</p>
      <p>{{ t('Выберите «Ответ SIP» и укажите код. График считает CDR по последнему ответу SIP с учётом общих фильтров. Для смены кода нажмите на него рядом с SIP.') }}</p>
      <p>{{ t('«Основной» задаёт масштаб оси Y по выбранному показателю. Значения выше шкалы видны в легенде. Нажмите ещё раз, чтобы вернуть автоматический масштаб.') }}</p>
      <p>{{ t('«Сбросить вид» возвращает показатель «Попытки», автоматический шаг и оба направления RTP. Фильтры не меняются.') }}</p>
      <p>{{ t('Для каждого ряда выберите столбцы, линию или область. Пропуски данных прерывают линию и заливку. Типы рядов сохраняются в шаблоне.') }}</p>
      <p>{{ t('«Заливка» закрашивает пространство под линией. Для RTP она действует на оба направления. При смене типа ряда настройка сбрасывается.') }}</p>
      <p>{{ t('Кнопка «Маркеры» показывает точки измерений. Для RTP она действует на оба направления показателя. Настройка сохраняется в шаблоне.') }}</p>
      <p>{{ t('«Сглаживание» скругляет линию или границу области между измерениями. Значения и пропуски сохраняются. При переходе к столбцам сглаживание отключается.') }}</p>
      <p>{{ t('Нажмите на образец цвета рядом с показателем. Для каждого направления RTP цвет выбирается отдельно. Чтобы сохранить цвета, создайте шаблон.') }}</p>
      <p>{{ t('Шестерёнка рядом с цветом открывает настройки названия в легенде. Для RTP можно подписать каждое направление. Названия сохраняются в шаблоне.') }}</p>
      <p>{{ t('Вызовы группируются по времени начала. Выберите интервал на графике, чтобы ограничить таблицы этим интервалом. Ссылки открывают звонки в новой вкладке.') }}</p>
      <p>{{ t('Качество усредняется по потокам с известным значением. Учитываются потоки с принятыми пакетами и известным направлением. В одном CDR может быть несколько потоков.') }}</p>
    </div>
    <div class="vm-bar plot-bar" :inert="busy">
      <ChartSeriesEditor :rows="rows" :lines="lines" :sip-codes="sipCodes" :codecs="codecs" @change="editRows" />
      <span v-if="quality" class="rtp-sides">
        <label v-for="side in rtpSides" :key="side" :class="side">
          <input v-model="view[side]" type="checkbox" :disabled="view[side] && activeSides.length === 1"
                 @change="configurationChanged">
          {{ directions[side] }}
        </label>
      </span>
      <span v-if="report && hasCalls && !showLegend" class="readout">{{ readout }}</span>
      <button class="action reset-view" :disabled="busy || (!customSeries && isDefaultChartView(view) && step === 0)"
              :aria-label="t('Сбросить вид')" :title="t('Сбросить вид')" @click="resetView">
        <RotateCcw :size="13" /><span>{{ t('Сбросить вид') }}</span>
      </button>
    </div>
    <p v-if="storageError" class="vm-bar failed" role="alert">{{ t('Настройки графика недоступны в хранилище браузера. Изменения действуют до ухода со страницы.') }}</p>
    <p v-if="fallback && report" class="vm-bar" role="status">
      {{ t('Сохранённый шаг {saved} даёт больше 180 интервалов. Для этого периода применён «Авто» ({actual}).',
        { saved: stepName(view.step), actual: stepName(report.step) }) }}
    </p>
    <p v-if="error" class="vm-bar failed" role="alert">{{ t(error) }}</p>
    <div v-if="busy" class="vm-empty" role="status">{{ t('Загрузка…') }}</div>
    <div v-else-if="report && !hasCalls" class="vm-empty">{{ t('Звонков не найдено') }}</div>
    <template v-else-if="report && scope">
      <div v-if="showLegend" class="vm-bar legend" role="group" :aria-label="t('Легенда')">
        <button v-for="line in lines" :key="line.id" :aria-pressed="!hidden.has(line.id)"
                :aria-label="line.label + ' · ' + line.axisLabel"
                :title="[line.label, line.name && line.group, line.name && typeof line.metric !== 'number' && metricLabel(line.metric, t), line.axisLabel].filter(Boolean).join(' · ')"
                @click="toggle(line.id)">
          <span class="swatch" :class="[line.filled ? 'area' : line.type, { marked: line.markers }]" :style="{ color: line.colour }" />
          <span class="legend-label"><bdi>{{ line.title }}</bdi>{{ line.suffix }}</span>
          <strong>{{ preview == null || hidden.has(line.id) ? '' : display(line.values[preview] ?? null) }}</strong>
        </button>
        <span v-if="hasData" class="readout">{{ readout }}</span>
      </div>
      <CdrPlot v-if="hasData" :points="points" :series="visible" :maximum="maximum" :right-maximum="rightMaximum" :labels="labels"
               :selected="selected" @preview="hovered = $event" @pin="pin" />
      <div v-else-if="!visible.length" class="vm-empty">{{ t('Все ряды скрыты. Выберите ряд в легенде.') }}</div>
      <div v-else class="vm-empty">{{ t('Нет данных') }}</div>
      <div class="vm-bar tabs">
        <button v-for="(label, key) of tabs" :key="key" class="action" :class="{ primary: tab === key }"
          :aria-pressed="tab === key" @click="tab = key">{{ t(label) }}</button>
        <template v-if="chosen">
          <CdrJournalLink :href="link(chosen)">{{ range(chosen) }} · {{ display(chosen.calls) }} CDR</CdrJournalLink>
          <button class="action" @click="selected = undefined"><X :size="13" />{{ t('Весь период') }}</button>
        </template>
        <span v-if="scope.unknown">{{ t('Без направления') }} · {{ display(scope.unknown) }}</span>
      </div>
      <div v-if="tab === 'time'" :key="selected" class="vm-scroll">
        <table :aria-label="t('Интервалы')">
          <thead><tr>
            <th>{{ t('Начало') }} · {{ zoneLabel }}</th>
            <th v-for="key in ['calls','answered','asr','acd','pdd'] as const" :key="key">{{ t(metricNames[key]) }}</th>
            <th v-for="side of rtpSides" :key="side">MOS {{ directions[side] }}</th>
          </tr></thead>
          <tbody>
            <tr v-for="p of chosen ? [chosen] : points" :key="p.from">
              <td><CdrJournalLink :href="link(p)" :title="range(p)">{{ formatTime(p.from, true) }}</CdrJournalLink></td>
              <td v-for="key in ['calls','answered','asr','acd','pdd'] as const" :key="key" :data-label="t(metricNames[key])">{{ display(p[key]) }}</td>
              <td v-for="side of rtpSides" :key="side" :data-label="'MOS ' + directions[side]">{{ display(p[side].Mos) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <ChartRtp v-else :scope="scope" :filters="chosen ? journal(chosen) : report.filters" :tab="tab" />
    </template>
  </section>
</template>

<style scoped>
.charts { overflow: auto }
.charts .vm-scroll { min-height: 145px }
.charts .control { width: auto }
.ip-groups { display: flex; gap: 6px; max-width: 100% }
.ip-group { min-width: 0; white-space: nowrap }
.charts .ip-group select { width: 120px; min-width: 0; text-overflow: ellipsis }
@container (max-width: 560px) {
  .ip-groups { flex-basis: 100%; order: 1 }
  .ip-group { flex: 1 }
  .charts .ip-group select { flex: 1; width: 0 }
  .charts :deep(form.vm-bar button) { order: 2 }
}
.charts .failed { color: #bb3447 }
.charts label { display: flex; align-items: center; gap: 5px; font-size: 12px }
.stamp { overflow-wrap: anywhere }
.help, .reset-view { margin-left: auto }
.rtp-sides { display: inline-flex; gap: 8px; white-space: nowrap }
.guide p { width: 100% }
.readout { font-variant-numeric: tabular-nums }
.legend button { display: inline-flex; align-items: center; gap: 5px; min-height: 23px; max-width: 100%; color: #233b57; font-size: 12px }
.legend-label { display: inline-flex; min-width: 0; white-space: pre }
.legend-label bdi { max-width: 24ch; overflow: hidden; text-overflow: ellipsis }
.legend .swatch, .legend strong { flex-shrink: 0 }
.legend button:hover .legend-label { text-decoration: underline }
.legend .swatch { width: 10px; height: 10px; border-radius: 2px; background: currentColor }
.legend .line { width: 14px; height: 2px }
.legend .area { width: 14px; border-top: 2px solid; background: color-mix(in srgb, currentColor 20%, transparent) }
.legend .marked { position: relative }
.legend .marked::after {
  content: ''; position: absolute; top: 0; left: 50%; transform: translate(-50%, -40%);
  width: 5px; height: 5px; border-radius: 50%; background: currentColor; box-shadow: 0 0 0 1px white;
}
.legend strong { min-width: 7ch; text-align: left; font-variant-numeric: tabular-nums }
.legend button[aria-pressed=false] .legend-label { color: var(--ui-muted); text-decoration: line-through }
.legend button[aria-pressed=false] .swatch { opacity: .35 }
.legend .readout { margin-left: auto; min-width: 285px; text-align: right }
a { color: #155ba8; font-weight: 600 }
a:hover { text-decoration: underline }
.charts :is(td,th) { text-align: right }
.charts :is(td,th):first-child { width: 21%; text-align: left }
@container (max-width: 890px) {
  .legend button { min-height: 32px }
  .legend .readout { min-width: 0; text-align: left }
  .charts :is(td,th):first-child { width: auto; grid-column: 1/-1 }
  .charts tbody tr { grid-template-columns: repeat(auto-fit,minmax(134px,1fr)) }
  .charts td[data-label] { grid-column: auto; grid-template-columns: auto 1fr }
  td[data-label]::before { text-align: left }
  .stamp, .readout { order: 1; flex-basis: 100% }
  .charts .tabs button { padding-inline: 6px }
}
@container (max-width: 365px) {
  .charts .reset-view { width:34px; justify-content:center }
  .reset-view span { display:none }
}
</style>
