<script setup lang="ts">
import { Ruler, Settings, X } from '@lucide/vue'
import { directions } from '#shared/rtp'
import { seriesMetric, isCodec, chartMetric, metricLabel, metricNames } from '~/lib/chart-preferences'
import { chartType, seriesKey, seriesLimit, type ChartSeries, type PlotSeries } from '~/lib/chart-series'

type ColourField = Pick<PlotSeries, 'id' | 'side' | 'colour'> & Pick<ChartSeries, 'metric' | 'groups'> & { label: string, group: string }
const props = defineProps<{ rows: ChartSeries[], lines: ColourField[], sipCodes: number[], codecs: number[] }>()
const emit = defineEmits<{ change: [rows: ChartSeries[]] }>()
const { t } = useUiLanguage()
function label(row: ChartSeries) {
  const group = row.groups && props.lines.find(line => seriesKey(line) === seriesKey(row))?.group
  return [metricLabel(row.metric, t), group].filter(Boolean).join(' · ')
}
const { can } = useAccess()
const { groups } = useDirectoryOptions()
const editing = shallowRef<{ index: number, row: ChartSeries }>()
function applySettings(row: ChartSeries) {
  const index = editing.value?.index
  if (index == null) return
  if (index === props.rows.length) emit('change', [...props.rows, row])
  else update(index, row)
  editing.value = undefined
}
function taken(metric: ChartSeries['metric'], index: number) {
  const key = seriesKey({ metric, groups: props.rows[index]?.groups })
  return props.rows.some((row, i) => i !== index && seriesKey(row) === key)
}
const compareProviders = computed(() => can('directories') && (groups.value.some(g => g.kind === 'ip') || (can('calls') && can('details'))))
const available = computed(() => chartMetric.options.filter(key => compareProviders.value || !taken(key, props.rows.length)))
const codecs = computed(() => [...new Set([...props.codecs.map(code => `codec:${code}` as const),
  ...props.rows.map(r => r.metric).filter(isCodec)])])
const param = ref<number>()
function chooseMetric(event: Event, index = props.rows.length) {
  const select = event.target as HTMLSelectElement
  const choice = select.value
  const current = props.rows[index]?.metric
  select.value = typeof current === 'number' ? 'sip' : current ?? ''
  if (choice === 'sip') param.value = index
  else setMetric(index, seriesMetric.parse(choice))
}
function setMetric(index: number, metric: ChartSeries['metric']) {
  param.value = undefined
  if (index === props.rows.length) {
    const row: ChartSeries = { metric, axis: 'left' }
    if (props.rows.some(item => item.metric === metric)) editing.value = { index, row }
    else emit('change', [...props.rows, row])
  }
  else if (metric !== props.rows[index]!.metric) update(index, { metric, colours: undefined, names: undefined })
}
function update(index: number, patch: Partial<ChartSeries>) {
  if (patch.type === 'bar') patch.smooth = undefined
  if (patch.type && patch.type !== 'line') patch.fill = undefined
  const updated = { ...props.rows[index]!, ...patch }
  emit('change', props.rows.map((row, i) => {
    if (i === index) return updated
    // Moving a primary series transfers its scale to the destination axis.
    if (updated.primary && row.primary && row.axis === updated.axis) return { ...row, primary: undefined }
    return row
  }))
}
function remove(index: number) {
  const next = props.rows.filter((_, i) => i !== index)
  if (next.length === 1) emit('change', [{ ...next[0]!, axis: 'left', primary: undefined }])
  else emit('change', next)
}
</script>

<template>
  <div v-for="(row, i) in rows" :key="i" class="series-row">
    <div class="metric-field" :class="{ 'sip-field': typeof row.metric === 'number' }">
      <select :value="typeof row.metric === 'number' ? 'sip' : row.metric" class="control metric"
              :aria-label="t('Показатель') + (rows.length === 1 ? '' : ' ' + (i + 1))" @change="chooseMetric($event, i)">
        <option v-for="key in chartMetric.options" :key="key" :value="key" :disabled="taken(key, i)">
          {{ t(metricNames[key]) }}
        </option>
        <optgroup v-if="codecs.length" :label="t('Кодеки')">
          <option v-for="codec in codecs" :key="codec" :value="codec" :disabled="taken(codec, i)">{{ metricLabel(codec, t) }}</option>
        </optgroup>
        <option value="sip">{{ typeof row.metric === 'number' ? 'SIP' : t('Ответ SIP') + '…' }}</option>
      </select>
      <button v-if="typeof row.metric === 'number'" class="action sip-param" type="button" aria-haspopup="dialog"
              :title="t('Код ответа SIP (Param)')" :aria-label="t('Код SIP') + ' ' + row.metric" @click="param = i">
        {{ row.metric }}
      </button>
    </div>
    <select :value="row.type ?? 'bar'" class="control series-type" :aria-label="t('Тип ряда') + ' · ' + label(row)"
            @change="update(i, { type: chartType.parse(($event.target as HTMLSelectElement).value) })">
      <option value="bar">{{ t('Столбец') }}</option>
      <option value="line">{{ t('Линия') }}</option>
      <option value="area">{{ t('Область') }}</option>
    </select>
    <select v-if="rows.length > 1" :value="row.axis" class="control axis-side" :aria-label="t('Ось Y') + ' · ' + label(row)"
            @change="update(i, { axis: ($event.target as HTMLSelectElement).value === 'right' ? 'right' : 'left' })">
      <option value="left">{{ t('Слева') }}</option>
      <option value="right">{{ t('Справа') }}</option>
    </select>
    <button v-if="rows.length > 1" type="button" class="action primary-series"
            :class="{ primary: row.primary }" :aria-pressed="!!row.primary"
            :aria-label="t('Основной ряд') + ' · ' + label(row)"
            :title="t('Основной ряд задаёт масштаб оси Y') + ' · ' + label(row)"
            @click="update(i, { primary: row.primary ? undefined : true })">
      <Ruler :size="15" /><span>{{ t('Основной') }}</span>
    </button>
    <div class="series-options">
      <button type="button" class="action markers" :class="{ primary: row.markers }"
              :aria-label="t('Маркеры') + ' · ' + label(row)" :aria-pressed="!!row.markers"
              :title="t('Маркеры') + ' · ' + label(row)" @click="update(i, { markers: !row.markers })">
        <svg width="18" height="16" viewBox="0 0 18 16" aria-hidden="true" fill="currentColor">
          <path d="M3 11 9 5 15 9" fill="none" stroke="currentColor" stroke-width="1.3" />
          <circle cx="3" cy="11" r="2.3" /><circle cx="9" cy="5" r="2.3" /><circle cx="15" cy="9" r="2.3" />
        </svg>
        <span>{{ t('Маркеры') }}</span>
      </button>
      <button v-if="row.type === 'line' || row.type === 'area'" type="button" class="action smooth"
              :class="{ primary: row.smooth }" :aria-pressed="!!row.smooth"
              :aria-label="t('Сглаживание') + ' · ' + label(row)"
              :title="t('Сглаживание') + ' · ' + label(row)" @click="update(i, { smooth: !row.smooth })">
        <svg width="18" height="16" viewBox="0 0 18 16" aria-hidden="true" fill="none" stroke="currentColor">
          <path d="M1 12C5 12 4 4 9 4S13 12 17 12" stroke-width="1.8" stroke-linecap="round" />
        </svg>
        <span>{{ t('Сглаживание') }}</span>
      </button>
      <button v-if="row.type === 'line'" type="button" class="action line-fill"
              :class="{ primary: row.fill }" :aria-pressed="!!row.fill"
              :aria-label="t('Заливка под линией') + ' · ' + label(row)"
              :title="t('Заливка под линией') + ' · ' + label(row)"
              @click="update(i, { fill: !row.fill })">
        <svg width="18" height="16" viewBox="0 0 18 16" aria-hidden="true" fill="currentColor">
          <path d="M1 10 7 4 12 8 17 3V14H1Z" opacity=".32" />
          <path d="M1 10 7 4 12 8 17 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" />
        </svg>
        <span>{{ t('Заливка') }}</span>
      </button>
      <label v-for="line in lines.filter(item => seriesKey(item) === seriesKey(row))" :key="line.id"
             class="colour" :title="t('Цвет') + ' · ' + line.label + ' · ' + line.colour">
        <span v-if="line.side">{{ directions[line.side] }}</span>
        <input type="color" :value="line.colour" :aria-label="t('Цвет') + ' · ' + line.label"
               @change="update(i, { colours: { ...row.colours, [line.side ?? 'value']: ($event.target as HTMLInputElement).value } })">
      </label>
      <button type="button" class="action series-settings" :class="{ named: row.names || row.groups }" aria-haspopup="dialog"
              :aria-label="t('Настройки ряда') + ' · ' + label(row)"
              :title="t('Настройки ряда') + ' · ' + label(row)" @click="editing = { index: i, row }">
        <Settings :size="14" />
      </button>
    </div>
    <button v-if="rows.length > 1" class="action remove-series" :aria-label="t('Удалить ряд') + ' · ' + label(row)"
            :title="t('Удалить ряд')" @click="remove(i)"><X :size="13" /></button>
  </div>
  <select v-if="rows.length < seriesLimit" class="control add-series" :aria-label="t('Добавить ряд')" @change="chooseMetric($event)">
    <option value="" disabled selected>+ {{ t('Добавить ряд') }}</option>
    <option v-for="key in available" :key="key" :value="key">{{ t(metricNames[key]) }}</option>
    <optgroup v-if="codecs.length" :label="t('Кодеки')">
      <option v-for="codec in codecs" :key="codec" :value="codec">{{ metricLabel(codec, t) }}</option>
    </optgroup>
    <option value="sip">{{ t('Ответ SIP') }}…</option>
  </select>
  <ChartSipParam v-if="param != null" :rows="rows" :index="param" :codes="sipCodes"
                 @apply="setMetric(param, $event)" @close="param = undefined" />
  <ChartSeriesNames v-if="editing" :row="editing.row" :index="editing.index" :rows="rows"
                    @apply="applySettings" @close="editing = undefined" />
</template>

<style scoped>
.series-row { display: flex; align-items: center; gap: 3px; max-width: 100% }
.series-options { display: contents }
.metric-field { display: contents }
.sip-field { display: flex; gap: 2px; min-width: 0; width: 102px }
.series-row .sip-field .metric { flex: 1; min-width: 0 }
.series-row .sip-field .sip-param { min-width: 38px; color: #155ba8; font-variant-numeric: tabular-nums }
.series-row .control, .add-series { width: auto }
.series-row .control { padding-inline: 5px }
.series-row .action { width: 28px; padding: 0 }
.series-row .named { color: #155ba8; background: #edf4ff; border-color: #9cbae3 }
.series-row .action span { display: none }
@container (min-width: 660px) {
  .series-row:not(:has(.axis-side)) .action { width: auto; padding-inline: 7px }
  .series-row:not(:has(.axis-side)) .action span { display: inline }
}
@container (min-width: 650px) {
  .series-row .action.primary-series { width: auto; padding-inline: 6px }
  .series-row .primary-series span { display: inline }
}
.series-row .colour {
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0;
  flex: 0 0 32px; min-width: 0; height: 28px; padding: 1px 3px; cursor: pointer;
  border: 1px solid var(--ui-line); border-radius: 4px; background: white;
  color: var(--ui-label); font-size: 10px; line-height: 12px; white-space: nowrap;
}
.colour:focus-within { outline: 2px solid #3576ca; outline-offset: 1px }
.colour input { width: 100%; flex: 1; min-height: 0; padding: 0; border: 0; background: none; cursor: pointer }
.colour input::-webkit-color-swatch-wrapper { padding: 1px 0 }
.colour input::-webkit-color-swatch { border: 1px solid #0002; border-radius: 2px }
.colour input::-moz-color-swatch { border: 1px solid #0002; border-radius: 2px }
.add-series { color: #155ba8 }
@container (max-width: 890px) {
  .series-row .action { width: 34px }
  .series-row .colour { height: 34px }
}
@container (max-width: 575px) {
  .series-row .control { min-width: 0; padding-inline: 3px }
  .series-row .action { flex-shrink: 0 }
}
@container (max-width: 540px) {
  .series-row:has(.axis-side) { width: 100%; gap: 2px }
  .series-row .control { padding-inline: 1px; font-size: 11px }
  .series-row .metric, .series-row .sip-field { flex: 1; width: auto }
  .series-row .series-type { width: 67px }
  .series-row .axis-side { width: 62px }
  .series-row .colour { flex-basis: 30px; padding-inline: 2px }
  .series-row .action { width: 30px }
}
@container (max-width: 490px) {
  .series-row:has(.axis-side) {
    display: grid; grid-template-columns: minmax(0, 1fr) 68px 63px 30px 30px; gap: 3px;
  }
  .series-row:has(.line-fill):not(:has(.axis-side)) {
    display: grid; grid-template-columns: minmax(0, 1fr) 68px; width: 100%;
  }
  .series-row .remove-series { grid-area: 1 / 5 }
  .series-row:has(.axis-side, .line-fill) .series-options { grid-column: 1 / -1; display: flex; gap: 3px }
  .series-row .series-options .action { width: auto; padding-inline: 4px }
  .series-row:has(.axis-side, .line-fill) .series-options .action span { display: inline }
  .series-row .series-options .colour { flex-basis: 34px }
}
@container (max-width: 420px) {
  .series-row:has(.axis-side, .line-fill) .series-options .smooth span { display: none }
}
</style>
