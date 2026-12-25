<script setup lang="ts">
import { metricNames } from '~/lib/chart-preferences'
type Metric = 'calls' | 'answered' | 'cps' | 'asr' | 'acd' | 'pdd'
const props = defineProps<{ points: ({ from: number, to: number } & Record<Metric, number | null>)[], metric: Metric }>()
const { t, locale } = useUiLanguage()
const { formatTime } = useTimeZone()
const index = ref(0)
const series = computed(() => ({ id: props.metric, axis: 'left' as const, type: 'bar' as const,
  values: props.points.map(p => p[props.metric]), colour: '#2869bb' }))
const labels = computed(() => props.points.map((p, i) => formatTime(p.from, true) + ' · ' + t(metricNames[props.metric]) + ' ' +
  (series.value.values[i]?.toLocaleString(locale.value, { maximumFractionDigits: 6 }) ?? '—')))
</script>
<template>
  <div class="timeline">
    <div>{{ labels[index] ?? labels[0] }}</div>
    <CdrPlot :points="points" :series="[series]" :maximum="Math.max(0, ...series.values.map(n => n ?? 0)) || 1"
             :labels="labels" :selected="index" @preview="i => { if (i != null) index = i }" @pin="index = $event" />
  </div>
</template>
<style scoped>
.timeline { display: grid; grid-template-columns: minmax(0, 1fr); gap: 5px; padding: 6px; min-width: 0 }
</style>
