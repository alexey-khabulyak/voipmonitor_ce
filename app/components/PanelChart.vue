<script setup lang="ts">
import type { InternalApi } from 'nitropack/types'
import type { DashboardRange } from '#shared/dashboard'
import { chartPayload, seriesRows } from '~/lib/panel-data'
import { axisMaximum, chartLines, seriesLabel, type ChartSeries } from '~/lib/chart-series'
import { defaultChartView } from '~/lib/chart-preferences'
const { t, locale } = useUiLanguage()
const { zone, formatTime } = useTimeZone()
const { load, groupLabel } = useDirectoryOptions()
const props = defineProps<{ range: DashboardRange, updated?: number, editing: boolean }>()
const model = defineModel<ChartSeries[]>()
const rows = computed<ChartSeries[]>(() => model.value ?? [{ metric: 'calls', axis: 'left', type: 'bar' }])
function update(next: ChartSeries[]) {
  model.value = next.map(row => ({ ...row, type: row.type ?? 'bar' }))
}
type Report = InternalApi['/api/calls/charts']['post']
const report = shallowRef<Report>()
const failed = ref(false)
const index = ref(0)
const payload = computed(() => JSON.stringify({ ...chartPayload(props.range,rows.value), zone:zone.value }))
const series = computed(() => JSON.stringify(rows.value))
watch([payload, () => props.updated, series], async ([json, , lines], old, cleanup) => {
  const request = new AbortController()
  cleanup(() => request.abort())
  // An automatic refresh changes only the window. Keep the last result on
  // screen until the new one arrives, like the rest of the dashboard.
  if (lines !== old?.[2]) report.value = undefined
  failed.value = false
  try {
    const data = await $fetch<Report>('/api/calls/charts', { method: 'POST', body: JSON.parse(json), signal: request.signal })
    if (!request.signal.aborted) report.value = data
  } catch {
    if (request.signal.aborted) return
    report.value = undefined
    failed.value = true
  }
}, { immediate: true })
onMounted(load)
const points = computed(() => report.value?.points ?? [])
const codes = computed(() => [...new Set(points.value.flatMap(p => Object.keys(p.responses).map(Number)))])
const codecs = computed(() => [...new Set(points.value.flatMap(p => Object.keys(p.codecs).map(Number)))])
const lines = computed(() => chartLines(rows.value, defaultChartView, points.value, report.value?.series).map(line => {
  const g = line.groups
  const group = [g?.sourceGroup && groupLabel('sourceGroup', g.sourceGroup),
    g?.destinationGroup && groupLabel('destinationGroup', g.destinationGroup), g?.headerRule].filter(Boolean).join(' / ')
  return { ...line, group, label: [seriesLabel(line, t).label, !line.name && group].filter(Boolean).join(' · ') }
}))
const labels = computed(() => points.value.map((p, i) => formatTime(p.from, true) + ' · ' +
  lines.value.map(line => line.label + ' ' + (line.values[i]?.toLocaleString(locale.value, { maximumFractionDigits: 6 }) ?? '—')).join(' · ')))
const csv = computed(() => seriesRows(points.value,lines.value,t,formatTime))
defineExpose({ csv })
</script>
<template>
  <div class="panel-chart">
    <div v-if="editing" class="vm-bar">
      <ChartSeriesEditor :rows="rows" :lines="lines" :sip-codes="codes" :codecs="codecs" @change="update" />
    </div>
    <template v-if="report">
      <div class="series">
        <span>{{ points[index] ? formatTime(points[index]!.from, true) : '' }}</span>
        <span v-for="line in lines" :key="line.id" :style="{ borderColor: line.colour }">{{ line.label }}
          <b>{{ line.values[index]?.toLocaleString(locale, { maximumFractionDigits: 6 }) ?? '—' }}</b></span>
      </div>
      <CdrPlot :points="points" :series="lines" :maximum="axisMaximum(lines, 'left')" :right-maximum="axisMaximum(lines, 'right')"
               :labels="labels" :selected="index" @preview="i => { if (i != null) index = i }" @pin="index = $event" />
    </template>
    <div v-else class="vm-empty">{{ t(failed ? 'Не удалось построить график. Повторите запрос.' : 'Загрузка…') }}</div>
  </div>
</template>
<style scoped>
.panel-chart { container-type: inline-size; min-width: 0; overflow: auto; font-size: 12px; padding: 4px }
.series { display: flex; flex-wrap: wrap; gap: 7px; padding: 5px }
.series span { overflow-wrap: anywhere }
.series span + span { padding-left: 4px; border-left: 6px solid }
</style>
