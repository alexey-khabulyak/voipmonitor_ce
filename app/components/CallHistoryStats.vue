<script setup lang="ts">
import { ChevronDown, ChevronUp } from '@lucide/vue'
import type { CallKey } from '#shared/cdrLinks'

type Metric = 'calls' | 'asr' | 'acd'
const props = defineProps<{ call: CallKey, days: string, side: string, period: string, asOf: string }>()
const metric = defineModel<Metric>('metric', { required: true })
const expanded = defineModel<boolean>('expanded', { required: true })
const { t, locale } = useUiLanguage()
const { zone, zoneLabel, formatTime } = useTimeZone()
const { data, status, refresh, clear } = useFetch(`/api/calls/${props.call.ID}/history-stats` as const, {
  query: computed(() => ({ date: props.call.calldate, side: props.side, days: props.days,
    period: props.period, asOf: props.asOf, zone: zone.value })), retry: 0,
})
onBeforeUnmount(() => clear())

const metrics = computed(() => [
  { id: 'calls', label: t('Звонки'), title: t('Количество звонков за весь период') },
  { id: 'asr', label: 'ASR', title: t('Доля звонков с ответом') },
  { id: 'acd', label: 'ACD', title: t('Среднее время разговора по звонкам с ответом, мин:сек') },
] as const)
const points = computed(() => data.value?.points ?? [])
const hourly = computed(() => props.days === '1')
const axis = computed(() => new Intl.DateTimeFormat(locale.value, {
  timeZone: zone.value, ...(hourly.value ? { hour: '2-digit', minute: '2-digit' } : { day: '2-digit', month: '2-digit' }),
}))
const offset = computed(() => new Intl.DateTimeFormat(locale.value, { timeZone: zone.value, timeZoneName: 'shortOffset' }))
const timeOffset = (ms: number) => offset.value.formatToParts(ms).find(p => p.type === 'timeZoneName')?.value
function value(key: Metric, n: number | null) {
  if (n == null) return '—'
  if (key === 'acd') return duration(n)
  return key === 'asr' ? n.toLocaleString(locale.value, { maximumFractionDigits: 1 }) + '%' : n.toLocaleString(locale.value)
}
const limit = computed(() => metric.value === 'asr' ? 100 : Math.max(1, ...points.value.map(p => p[metric.value] ?? 0)))
const cursor = ref<number>()
const hover = ref<number>()
watch(data, () => { cursor.value = hover.value = undefined })
const current = computed(() => hover.value ?? cursor.value ?? Math.max(0, points.value.findLastIndex(p => p.calls > 0)))
const point = computed(() => points.value[current.value])
const caption = computed(() => {
  const p = point.value
  if (!p) return ''
  return formatTime(p.start, true) + ' – ' + formatTime(p.end) + ' ' + (hourly.value ? timeOffset(p.start) : zoneLabel.value)
})
const readout = computed(() => {
  const p = point.value
  if (!p) return ''
  return t('Звонки') + ' ' + p.calls.toLocaleString(locale.value) + ' · ' + t('С ответом') + ' ' + p.answered.toLocaleString(locale.value)
    + ' · ASR ' + value('asr', p.asr) + ' · ACD ' + value('acd', p.acd)
})
const width = ref(640)
const plot = ref<HTMLElement>()
watch(plot, (el, _, cleanup) => {
  if (!el) return
  const observer = new ResizeObserver(([entry]) => { if (entry) width.value = entry.contentRect.width })
  observer.observe(el)
  cleanup(() => observer.disconnect())
})
const ticks = computed(() => {
  const last = points.value.length - 1
  const step = Math.ceil(51 * points.value.length / width.value)
  const indices = new Set([0, last])
  for (let i = step; i <= last - step; i += step) indices.add(i)
  return indices
})
function move(event: KeyboardEvent) {
  const last = points.value.length - 1
  const index = current.value
  switch (event.key) {
    case 'Home': cursor.value = 0; break
    case 'End': cursor.value = last; break
    case 'ArrowUp': case 'ArrowRight': cursor.value = Math.min(last, index + 1); break
    case 'ArrowDown': case 'ArrowLeft': cursor.value = Math.max(0, index - 1); break
    default: return
  }
  hover.value = undefined
  event.preventDefault()
}
</script>

<template>
  <section class="trends" :class="metric" :aria-label="t('Статистика абонента')">
    <div v-if="status === 'error'" class="notice" role="alert">
      {{ t('Статистика недоступна.') }}
      <button class="action" @click="refresh()">{{ t('Повторить') }}</button>
    </div>
    <div v-else-if="!data || status === 'pending'" class="notice" role="status">{{ t('Загрузка статистики…') }}</div>
    <template v-else>
      <div class="metrics">
        <button v-for="m in metrics" :key="m.id" :title="m.title" :aria-pressed="metric === m.id"
                :disabled="!data.total.calls" @click="metric = m.id; expanded = true">
          {{ m.label }} <strong>{{ value(m.id, data.total[m.id]) }}</strong>
        </button>
        <span>{{ t('С ответом') }} <strong>{{ data.total.answered.toLocaleString(locale) }}</strong></span>
        <button v-if="data.total.calls" class="toggle" :aria-expanded="expanded"
                :aria-label="expanded ? t('Скрыть график') : t('Показать график')" @click="expanded = !expanded">
          {{ hourly ? t('По часам') : t('По дням') }}
          <ChevronUp v-if="expanded" :size="14" /><ChevronDown v-else :size="14" />
        </button>
      </div>
      <div v-if="expanded && data.total.calls && point" class="graph">
        <div class="scale" aria-hidden="true">
          <span>{{ value(metric, limit) }}</span>
          <span>{{ value(metric, 0) }}</span>
        </div>
        <div ref="plot" class="plot" :class="{ dense: width < points.length * 38 }" tabindex="0" role="slider" :aria-label="t('График звонков. Стрелки переключают интервалы.')"
             :aria-valuemin="1" :aria-valuemax="points.length" :aria-valuenow="current + 1" :aria-valuetext="caption + ' · ' + readout"
             @keydown="move" @pointerleave="hover = undefined">
          <div v-for="(p, i) in points" :key="p.start" class="slot" :class="{ active: i === current }"
               @pointerenter="hover = i" @click="cursor = i">
            <i v-if="p[metric] != null" :class="{ zero: p[metric] === 0 }"
               :style="{ height: (p[metric] ?? 0) * 100 / limit + '%' }" />
            <span v-if="ticks.has(i)">{{ axis.format(p.start) }}</span>
          </div>
        </div>
        <div class="readout"><span>{{ caption }}</span><strong>{{ readout }}</strong></div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.trends { --accent: #205eb8; --bar: #76a6e2; border-bottom: 1px solid var(--ui-line); color: var(--ui-label) }
.asr { --accent: #08755d; --bar: #61bda6 }
.acd { --accent: #6951b0; --bar: #ab9ad9 }
.notice { padding: 6px 10px }
.metrics, .metrics button, .metrics > span { display: flex; align-items: center; flex-wrap: wrap }
.metrics { background: #f9fbfe; padding: 0 4px }
.metrics button, .metrics > span { min-height: 30px; gap: 5px; padding: 3px 10px }
.metrics button:hover:not(:disabled) { background: #e7f1ff }
.metrics button[aria-pressed=true] { color: var(--accent); background: white; box-shadow: inset 0 -2px var(--accent) }
.metrics .toggle { margin-left: auto; font-size: 11px }
.graph { display: grid; grid-template-columns: auto 1fr; gap: 0 9px; padding: 9px 10px 5px; font-size: 11px }
.scale { display: flex; flex-direction: column; justify-content: space-between; text-align: right; margin: -5px 0; color: var(--ui-muted) }
.plot { display: flex; height: 74px; border-block: 1px solid var(--ui-line);
  background: linear-gradient(transparent calc(50% - .5px), #e7edf5 50%, transparent calc(50% + .5px)) }
.plot:focus-visible { outline: 2px solid #75a8ff; outline-offset: 1px }
.slot { flex: 1; position: relative; display: flex; justify-content: center; align-items: end; cursor: pointer }
.slot.active { background: #eaf2fe }
.slot i { width: 65%; max-width: 46px; min-height: 2px; background: var(--bar); border-radius: 2px 2px 0 0 }
.slot i.zero { min-height: 1px; border-radius: 0 }
.slot.active i { background: var(--accent) }
.slot span { position: absolute; top: calc(100% + 3px); color: var(--ui-muted); white-space: nowrap; pointer-events: none }
.dense .slot:first-child span { left: 0 }
.dense .slot:last-child span { right: 0 }
.readout { grid-column: 1 / -1; margin-top: 21px; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 2px 10px }
.readout strong { color: var(--accent); font-weight: 600 }
@container call-window (max-width: 550px) {
  .metrics button, .metrics > span { min-height: 34px; padding-inline: 5px; font-size: 11px; gap: 3px }
  .metrics > span { display: none }
  .graph { padding-inline: 7px; column-gap: 5px }
  .plot { height: 64px }
}
@container call-window (max-width: 385px) {
  .metrics .toggle { font-size: 0; gap: 0 }
}
</style>
