<script setup lang="ts">
import { chartPaths, type PlotSeries } from '~/lib/chart-series'

const props = defineProps<{
  points: { from: number, to: number }[]
  series: PlotSeries[]
  maximum?: number
  rightMaximum?: number
  labels: string[]
  selected?: number
}>()
const emit = defineEmits<{ preview: [index?: number], pin: [index: number] }>()
const { locale } = useUiLanguage()
const { formatTime } = useTimeZone()
const display = (n: number) => n.toLocaleString(locale.value, { maximumFractionDigits: n > 0 && n < 0.01 ? 6 : 3 })
const limit = (row: PlotSeries) => row.axis === 'right' ? props.rightMaximum : props.maximum
const columns = computed(() => props.series.filter(row => row.type === 'bar'))
const curves = computed(() => props.series.flatMap(row => {
  const maximum = limit(row)
  if (row.type === 'bar' || !maximum) return []
  return [{ ...row, ...chartPaths(row.values, maximum, row) }]
}))
const areas = computed(() => curves.value.filter(row => row.filled && row.fill))
const clipCurves = computed(() => curves.value.some(row => row.values.some(n => n != null && n > limit(row)!)))
const viewBox = computed(() => '0 0 ' + props.points.length + ' 100')
const minWidth = computed(() => {
  const slot = Math.max(8, columns.value.length * (columns.value.some(row => row.markers) ? 8 : 3.5))
  return Math.max(220, slot * props.points.length)
})
function height(row: PlotSeries, index: number) {
  const maximum = limit(row)
  const value = row.values[index]
  if (value == null || !maximum) return '0'
  const exact = (Math.min(1, value / maximum) * 100) + '%'
  return row.markers ? exact : 'max(2px, ' + exact + ')'
}
const ticks = computed(() => {
  const rows = props.points
  if (!rows.length) return []
  const long = rows.at(-1)!.to - rows[0]!.from > 86400000
  const count = Math.min(6, Math.floor(rows.length / 2))
  return Array.from({ length: Math.max(0, count - 1) }, (_, i) => {
    const index = Math.round(rows.length * (i + 1) / count)
    return { position: index / rows.length * 100 + '%', label: formatTime(rows[index]!.from, long) }
  })
})
</script>

<template>
  <div class="plot">
    <div class="scale">
      <template v-if="maximum"><span>{{ display(maximum) }}</span><span>{{ display(maximum / 2) }}</span><span>0</span></template>
    </div>
    <div class="track">
    <div class="axis" :style="{ minWidth: minWidth + 'px' }">
    <div class="bars" :class="{ 'clip-curves': clipCurves }" @mouseleave="emit('preview')">
      <svg v-if="areas.length" class="areas" aria-hidden="true" :viewBox="viewBox" preserveAspectRatio="none">
        <path v-for="row in areas" :key="row.id" :d="row.fill" :fill="row.colour" fill-opacity=".18" />
      </svg>
      <button v-for="(point, index) in points" :key="point.from" :aria-pressed="selected === index"
        :aria-label="labels[index]" @mouseenter="emit('preview', index)" @focus="emit('preview', index)"
        @blur="emit('preview')" @click="emit('pin', index)">
        <span v-for="row in columns" :key="row.id"
              :class="[row.side, { marked: row.markers && row.values[index] != null && row.values[index] <= (limit(row) ?? 0) }]"
              :style="{ height: height(row, index), backgroundColor: row.colour }" />
      </button>
      <svg v-if="curves.length" class="curves" aria-hidden="true" :viewBox="viewBox" preserveAspectRatio="none">
        <g v-for="row in curves" :key="row.id" :stroke="row.colour" fill="none" stroke-linecap="round" stroke-linejoin="round">
          <path v-if="row.stroke" :d="row.stroke" stroke-width="2" vector-effect="non-scaling-stroke" />
        </g>
        <template v-for="row in curves" :key="row.id">
          <template v-if="row.dots">
            <path v-if="row.markers" :d="row.dots" stroke="white" stroke-width="7" stroke-linecap="round" vector-effect="non-scaling-stroke" />
            <path :d="row.dots" :stroke="row.colour" stroke-width="5" stroke-linecap="round" vector-effect="non-scaling-stroke" />
          </template>
        </template>
      </svg>
    </div>
    <div class="times">
      <span>{{ formatTime(points[0]!.from, true) }}</span>
      <span v-for="tick of ticks" :key="tick.position" class="tick" :style="{ left: tick.position }">{{ tick.label }}</span>
      <span>{{ formatTime(points.at(-1)!.to, true) }}</span>
    </div>
    </div>
    </div>
    <div v-if="rightMaximum" class="scale right">
      <span>{{ display(rightMaximum) }}</span><span>{{ display(rightMaximum / 2) }}</span><span>0</span>
    </div>
  </div>
</template>

<style scoped>
.plot { padding: 11px 12px 4px 6px; display: grid; grid-template-columns: max-content 1fr; grid-auto-flow: column; gap: 4px 8px; font-size: 11px; color: var(--ui-muted); border-bottom: 1px solid var(--ui-line) }
.scale, .times { display: flex; justify-content: space-between }
.plot { --plot-height: clamp(120px, 23vh, 250px) }
.scale { flex-direction: column; align-items: end; margin-top: -7px; height: calc(var(--plot-height) + 14px) }
.scale.right { align-items: start }
.track { min-width: 0; overflow-x: auto; margin-top: -4px; padding-top: 4px }
.times { position: relative; margin-top: 4px; gap: 6px; white-space: nowrap; min-width: max-content }
.tick { position: absolute; transform: translateX(-50%) }
.bars { display: flex; position: relative; height: var(--plot-height); border-block: 1px solid var(--ui-line);
  background: linear-gradient(var(--ui-line),var(--ui-line)) center / 100% 1px no-repeat }
.areas, .curves { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible }
.clip-curves svg { clip-path: inset(0 -4px -4px) }
.bars button { display: flex; flex: 1; justify-content: center; align-items: end; min-width: 0; gap: 1px }
.bars button::before, .bars button::after { content: ''; flex: .18; max-width: 5px }
.bars button:hover, .bars button:focus-visible { background: #e9f2ff; outline-offset: -1px }
.bars button[aria-pressed=true] { background: #d7e8ff; box-shadow: inset 0 0 0 1px #5086ca }
.bars span { position: relative; flex: 1; max-width: 54px; border-radius: 2px 2px 0 0 }
.bars .marked::after {
  content: ''; position: absolute; top: 0; left: 50%; transform: translate(-50%, -50%);
  width: 5px; height: 5px; border-radius: 50%; background-color: inherit; box-shadow: 0 0 0 1px white;
  pointer-events: none;
}
@container (max-width: 1080px) { .tick { display: none } }
@container (max-width: 890px) {
  .plot { padding-inline: 5px; --plot-height: 110px }
  .times { font-size: 10px }
}
</style>
