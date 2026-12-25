<script setup lang="ts">
import { ChevronLeft, ChevronRight, RotateCcw, ZoomIn } from '@lucide/vue'
import { nearestTime, qualityPoints, traceSegments, type Measure, type QualityCapture } from '#shared/quality'
import { directions } from '#shared/rtp'

const props = defineProps<{ id: string, date: string, duration: number | null, answer?: number | null, estimated?: boolean }>()
const { t, locale, decimal } = useUiLanguage()
const { zoneLabel, formatTime, sensorTime } = useTimeZone()
const { data, error, execute, clear } = useFetch<QualityCapture>(`/api/calls/${props.id}/quality`, {
  query: { date: props.date }, retry: 0,
})
onBeforeUnmount(() => clear())
const receiver = ref(false)
const sides = ref([4, 8])
const origin = sensorTime(props.date)
const start = computed(() => props.answer == null ? null : origin + props.answer / 1000)
const all = computed(() => data.value ? qualityPoints(data.value, receiver.value) : [])
const points = computed(() => all.value.filter(p => sides.value.includes(p.stream.direction)))
const span = computed(() => [Math.min(origin, all.value[0]?.time ?? origin),
  Math.max(origin + Math.max(props.duration ?? 0, 1) * 1000, (all.value.at(-1)?.time ?? origin) + (receiver.value ? 0 : 1000))] as const)
const zoom = ref<[number,number]>()
const range = computed(() => zoom.value ?? span.value)
const from = computed(() => range.value[0])
const to = computed(() => range.value[1])
const visible = computed(() => points.value.filter(p => p.time >= from.value && p.time <= to.value))
const times = computed(() => [...new Set(visible.value.map(p => p.time))])
const chosen = ref<number>()
const pinned = ref(false)
const selected = computed(() => chosen.value ?? times.value.at(-1))
const active = computed(() => visible.value.filter(p => p.time === selected.value))
const index = computed(() => times.value.indexOf(selected.value ?? -1))
const chart = ref<HTMLElement>()
const width = ref(800)
watch(chart, (el, _, cleanup) => {
  if (!el) return
  const observer = new ResizeObserver(([entry]) => { if (entry) width.value = Math.max(130, Math.floor(entry.contentRect.width)) })
  observer.observe(el)
  cleanup(() => observer.disconnect())
})
const format = new Intl.NumberFormat(locale.value, { maximumFractionDigits: 4 })
const num = (n: number | null | undefined) => n == null ? '—' : format.format(n)
const clock = (ms: number) => formatTime(ms) + (receiver.value ? decimal.value + String(Math.floor(ms) % 1000).padStart(3, '0') : '')
const offset = (ms: number) => num(Math.round(ms - origin) / 1000)
const side = (direction: number) => direction === 4 ? directions.rtpA : directions.rtpB
const left = 56
const right = computed(() => width.value - 16)
const x = (ms: number) => left + (ms - from.value) * (right.value - left) / (to.value - from.value)
const ticks = computed(() => {
  const count = width.value < 400 ? 2 : width.value < 620 ? 4 : 6
  const interval = (to.value - from.value) / count
  const factor = 10 ** Math.floor(Math.log10(interval))
  const step = [1, 2, 2.5, 5, 10].find(n => n * factor >= interval)! * factor
  const values = [from.value]
  const first = Math.ceil((from.value - origin) / step) * step + origin
  for (let tick = first; tick < to.value; tick += step) {
    if (tick - from.value > interval * 0.6 && to.value - tick > interval * 0.75) values.push(tick)
  }
  return [...values, to.value]
})
const measures = computed(() => {
  const items: { key: Measure, label: string }[] = [
    { key: 'loss', label: receiver.value ? t('Потери, %') : t('Пропуски RTP, %') },
    { key: 'jitter', label: t('Джиттер, мс') },
  ]
  if (!receiver.value) items.push({ key: 'variation', label: t('Изменение задержки, мс') })
  return items
})
const series = computed(() => {
  const streams = new Map<number, typeof visible.value>()
  for (const point of visible.value) {
    const id = data.value!.streams.indexOf(point.stream)
    if (!streams.has(id)) streams.set(id, [])
    streams.get(id)!.push(point)
  }
  return [...streams.values()]
})
const plots = computed(() => measures.value.map(({ key, label }) => {
  const maximum = visible.value.reduce((v,p) => Math.max(v, p[key] ?? 0), 0)
  const scale = 10 ** Math.floor(Math.log10(maximum || 1))
  const top = Math.max(0.001, Math.ceil((maximum || 1) / scale) * scale)
  const y = (v: number) => 92 - 80 * v / top
  const traces = series.value.map(group => {
    const segments = receiver.value ? [group.filter(p => p[key] != null)] : traceSegments(group, key, x)
    const paths = receiver.value ? '' : segments.map(segment =>
      segment.map((p,i) => (i ? 'L' : 'M') + x(p.time) + ',' + y(p[key]!)).join('')).join('')
    const marks = segments.flatMap(segment => segment.length < 60 || receiver.value ? segment : [])
      .map(p => ({ x: x(p.time), y: y(p[key]!) }))
    return { direction: group[0]!.stream.direction, paths, marks }
  })
  const stats = [4, 8].filter(d => sides.value.includes(d)).map(direction => {
    const values = visible.value.flatMap(p => p.stream.direction === direction && p[key] != null ? [p[key]] : []).sort((a,b) => a-b)
    return { direction, count: values.length, p95: values[Math.ceil(values.length * .95)-1], peak: values.at(-1) }
  })
  return { key, label, y, top, traces, stats }
}))
const drag = ref<number>()
const hover = ref<number>()
function reset() {
  zoom.value = chosen.value = drag.value = hover.value = undefined
  pinned.value = false
}
watch(receiver, reset)
watch(sides, reset)
function step(amount: number) {
  chosen.value = times.value[Math.max(0, Math.min(times.value.length-1, index.value + amount))]
  pinned.value = true
}
function position(e: PointerEvent) {
  const px = e.clientX - (e.currentTarget as SVGSVGElement).getBoundingClientRect().left
  return from.value + Math.max(0, Math.min(1, (px - left) / (right.value - left))) * (to.value - from.value)
}
function move(e: PointerEvent) {
  if (drag.value != null) hover.value = position(e)
  else if (!pinned.value) chosen.value = times.value[nearestTime(times.value, position(e))]
}
function begin(e: PointerEvent) {
  if (e.button !== 0 || !e.isPrimary) return
  const el = e.currentTarget as SVGSVGElement
  el.setPointerCapture(e.pointerId)
  drag.value = hover.value = position(e)
}
function end(e: PointerEvent) {
  if (drag.value == null) return
  const a = Math.min(drag.value,position(e)), b = Math.max(drag.value,position(e))
  drag.value = hover.value = undefined
  if (x(b) - x(a) > 8 && b - a >= 100) {
    zoom.value = [a,b]
    pinned.value = false
    chosen.value = undefined
  } else {
    const next = times.value[nearestTime(times.value,position(e))]
    pinned.value = !pinned.value || chosen.value !== next
    chosen.value = next
  }
}
function zoomIn() {
  if (selected.value == null) return
  const half = (to.value - from.value) / 4
  const low = Math.max(from.value, Math.min(selected.value - half, to.value - 2*half))
  zoom.value = [low, low + 2*half]
}
const resets = computed(() => visible.value.reduce((sum,p) => sum + p.resets, 0))
const problem = computed(() => {
  switch (error.value?.statusCode) {
    case 404: return t('На сенсоре нет файла RTP для этого звонка.')
    case 413: return t('Слишком много потоков или измерений. Скачайте PCAP из обзора.')
    case 415: case 422: return t('Сенсор не смог прочитать файл захвата.')
    case 429: return t('Сервер занят')
    default: return t('Не удалось загрузить показатели качества.')
  }
})
</script>

<template>
  <section class="quality" :aria-label="t('Качество')">
    <p v-if="error" role="alert">{{ problem }} <button class="action" @click="execute()">{{ t('Повторить') }}</button></p>
    <p v-else-if="!data" role="status">{{ t('Загрузка…') }}</p>
    <template v-else>
      <div class="tools">
        <div class="source">
          <button :aria-pressed="!receiver" @click="receiver = false">{{ t('Сенсор') }} · RTP</button>
          <button :aria-pressed="receiver" @click="receiver = true">{{ t('Получатель') }} · RTCP</button>
        </div>
        <label v-for="dir in [4,8]" :key="dir" :class="'d' + dir">
          <input v-model="sides" type="checkbox" :value="dir" :disabled="sides.length === 1 && sides.includes(dir)">
          {{ side(dir) }}
        </label>
        <div class="actions">
          <button class="action" :disabled="!times.length || to - from < 200" :title="t('Увеличить')" :aria-label="t('Увеличить')" @click="zoomIn"><ZoomIn :size="14" /></button>
          <button class="action" :disabled="!zoom && !pinned" @click="reset"><RotateCcw :size="13" />{{ t('Сбросить') }}</button>
        </div>
      </div>
      <p v-if="data.partial || data.skipped || data.limited" class="warning">{{ t('Неполный захват.') }}
        <span v-if="data.skipped">{{ t('Пропущено кадров —') }} {{ data.skipped }}</span>
        <span v-if="data.limited">{{ t('Достигнут предел измерений.') }}</span>
      </p>
      <div class="ruler">
        <strong>{{ t('От начала, с') }}</strong> · {{ formatTime(origin, true) }} {{ zoneLabel }}
        <span v-if="start != null" class="answer">{{ t('Ответ') }} {{ estimated ? '≈' : '' }}{{ offset(start) }} {{ t('с') }}</span>
      </div>
      <p v-if="!times.length" role="status">{{ t('Нет измерений для выбранного источника, направления или интервала.') }}</p>
      <template v-else>
        <div ref="chart" class="charts" tabindex="0" role="group" :aria-label="t('Графики качества. Стрелки переключают измерения.')"
             @keydown.left.prevent="step(-1)" @keydown.right.prevent="step(1)">
          <div v-for="plot in plots" :key="plot.key" class="plot">
            <div class="heading">
              <strong>{{ plot.label }}</strong>
              <span v-for="s in plot.stats" :key="s.direction" :class="'d' + s.direction">
                {{ side(s.direction) }} · {{ s.count ? 'P95 ' + num(s.p95) + ' / ' + t('макс.') + ' ' + num(s.peak) : t('Нет данных') }}
              </span>
            </div>
            <svg :width="width" height="117" :aria-label="plot.label" role="img"
                 @pointermove="move" @pointerdown="begin" @pointerup="end" @pointercancel="drag = hover = undefined">
              <g v-for="v in [0,plot.top / 2,plot.top]" :key="v">
                <path :d="'M'+left+','+plot.y(v)+'H'+right" class="rule" />
                <text :x="left - 7" :y="plot.y(v) + 4" text-anchor="end">{{ num(v) }}</text>
              </g>
              <g v-for="(tick, i) in ticks" :key="i">
                <path :d="'M'+x(tick)+',12V92'" class="rule" />
                <text :x="x(tick)" y="110" :text-anchor="i === ticks.length - 1 ? 'end' : 'middle'">{{ offset(tick) }}</text>
              </g>
              <path v-if="start != null && start >= from && start <= to" :d="'M'+x(start)+',5V96'" stroke="#108165" stroke-dasharray="4 3" />
              <g v-for="(trace,i) in plot.traces" :key="i" :class="'d' + trace.direction">
                <path v-if="trace.paths" :d="trace.paths" fill="none" stroke="currentColor" :stroke-width="trace.direction === 4 ? 2.4 : 1.8"
                      :stroke-dasharray="trace.direction === 8 ? '5 3' : undefined" />
                <circle v-for="(m,j) in trace.marks" :key="j" :cx="m.x" :cy="m.y" :r="trace.direction === 4 ? 3.2 : 2.3" fill="currentColor" />
              </g>
              <path v-if="selected != null" :d="'M'+x(selected)+',5V97'" stroke="#53647b" :stroke-dasharray="pinned ? undefined : '2 2'" />
              <template v-for="(p,i) in active" :key="i">
                <circle v-if="p[plot.key] != null" :cx="x(p.time)" :cy="plot.y(p[plot.key]!)" :r="p.stream.direction === 4 ? 6 : 4"
                        :class="'d'+p.stream.direction" fill="white" stroke="currentColor" stroke-width="2" />
              </template>
              <rect v-if="drag != null && hover != null" :x="Math.min(x(drag),x(hover))" y="5" height="93" :width="Math.abs(x(drag)-x(hover))" fill="#266ed325" />
            </svg>
          </div>
        </div>
        <div class="readout">
          <div class="steps">
            <button class="action" :disabled="index <= 0" :aria-label="t('Назад')" @click="step(-1)"><ChevronLeft :size="14" /></button>
            <strong v-if="selected != null">{{ clock(selected) }} · {{ offset(selected) }} {{ t('с') }}</strong>
            <button class="action" :disabled="index >= times.length - 1" :aria-label="t('Далее')" @click="step(1)"><ChevronRight :size="14" /></button>
          </div>
          <div>
            <div v-for="(p,i) in active" :key="i" class="sample">
              <b :class="'d'+p.stream.direction">{{ side(p.stream.direction) }}</b>
              <span>SSRC {{ p.stream.ssrc }}</span><span>{{ codecName(p.stream.payload) }}</span>
              <span v-if="p.received != null">{{ t('Принято') }} {{ p.received }}</span>
              <span>{{ receiver ? t('Потеряно всего') : t('Пропуски') }} {{ p.lost }} · {{ num(p.loss) }}%</span>
              <span>{{ t('Джиттер') }} {{ num(p.jitter) }} {{ t('мс') }}</span>
              <span v-if="!receiver">Δ {{ num(p.variation) }} {{ t('мс') }}</span>
              <span v-if="p.resets" class="redirect">{{ t('Разрыв') }}</span>
            </div>
          </div>
        </div>
        <p v-if="resets" class="warning">{{ t('Скачки меток или нумерации RTP исключены из расчёта джиттера.') }} · {{ resets }}</p>
      </template>
      <p class="note">{{ receiver ? t('Точки соответствуют отчётам RTCP. Потери в процентах относятся к интервалу отчёта.') :
        t('За каждую секунду показаны доля пропусков номеров RTP, пиковый джиттер и максимальное изменение задержки соседних пакетов. Пропуски в захвате могут отличаться от сетевых потерь.') }}
        {{ t('Нажмите для фиксации, выделите интервал для увеличения. Пустые участки означают отсутствие измерений.') }}</p>
    </template>
  </section>
</template>

<style scoped>
.quality { font-size: 12px; color: var(--ui-label); overflow-wrap: anywhere }
.tools, .source, .actions, .steps, label, .heading, .readout, .sample { display: flex; align-items: center; gap: 5px }
.tools, .heading, .readout, .sample { flex-wrap: wrap; gap: 4px 14px }
.tools, p, .heading, .ruler, .readout { padding: 5px 10px; border-bottom: 1px solid var(--ui-line) }
.tools, .readout, .note { background: var(--ui-toolbar) }
.heading { background: var(--ui-heading); padding-block: 3px }
.heading strong { margin-right: auto }
.source { gap: 0 }
.source button { border: 1px solid #b6c8de; padding: 4px 8px; background: white }
.source button:first-child { border-radius: 4px 0 0 4px }
.source button:last-child { margin-left: -1px; border-radius: 0 4px 4px 0 }
.source [aria-pressed=true] { background: #e4efff; color: #1551ac; border-color: #80a6d9; font-weight: 600; z-index: 1 }
.actions { margin-left: auto }
.readout { min-height: 47px }
label { font-size: inherit; cursor: pointer; accent-color: currentColor }
.d4 { color: #175cba }
.d8 { color: #ad4b0d }
.answer { margin-left: 12px; color: #097357; border-left: 2px dashed #108165; padding-left: 5px }
svg[role=img] { display: block; touch-action: pan-y; cursor: crosshair; user-select: none; max-width: 100% }
text { font: 11px "Segoe UI", sans-serif; fill: var(--ui-muted) }
.rule { stroke: #dee5ee; stroke-width: 1 }
.charts:focus-visible { outline: 2px solid #75a8ff; outline-offset: -2px }
.sample { gap: 2px 10px }
.note { color: var(--ui-muted) }
.warning { background: #fff7e2; color: #794700 }
@container call-window (max-width: 610px) {
  .heading strong { width: 100% }
  .source { width: 100% }
  .source button { flex: 1 }
  .answer { display: inline-block; white-space: nowrap; margin-left: 4px }
  @media (min-height: 580px) {
    .readout { position: sticky; bottom: 0; border-top: 1px solid var(--ui-line); max-height: 155px; overflow-y: auto }
  }
  .sample { gap: 1px 5px }
  .steps { margin: auto }
  .ruler { padding-inline: 6px }
  .tools { gap: 4px 8px }
  .tools, .heading, .readout { padding-inline: 6px }
  .source button { min-height: 32px }
  .actions button { padding-inline: 5px }
  .tools label { min-height: 30px }
}
</style>
