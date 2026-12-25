<script setup lang="ts">
import { registrationColours as colours, seriesRows } from '~/lib/panel-data'
import { registrationStates } from '#shared/registrations'
import type { DashboardRange } from '#shared/dashboard'
const { t } = useUiLanguage()
const { zone, formatTime } = useTimeZone()
const props = defineProps<{ range: DashboardRange, updated?: number, editing: boolean }>()
const model = defineModel<number[]>()
const selected = computed(() => model.value ?? [1, 2])
const label = (code: number) => t(registrationStates.history[code as keyof typeof registrationStates.history])
function toggle(code: number) {
  model.value = selected.value.includes(code) ? selected.value.filter(c => c !== code) : [...selected.value, code]
}
const index = ref(0)
const points = shallowRef<{ from: number, to: number, counts: Record<number, number> }[]>([])
const failed = ref(false)
watch([() => props.range, () => props.updated, zone], async ([range], _, cleanup) => {
  const request = new AbortController()
  cleanup(() => request.abort())
  // An automatic refresh changes only the window. Keep the last result on
  // screen until the new one arrives, like the rest of the dashboard.
  failed.value = false
  try {
    const data = await $fetch('/api/dashboard-registrations', { method:'POST', body:{ ...range, zone:zone.value }, signal:request.signal })
    if (!request.signal.aborted) points.value = data
  } catch {
    if (request.signal.aborted) return
    points.value = []
    failed.value = true
  }
}, { immediate: true })
const series = computed(() => selected.value.map(code => ({ id: String(code), axis: 'left' as const, type: 'bar' as const,
  colour: colours[code - 1]!, values: points.value.map(p => p.counts[code] ?? 0) })))
const labels = computed(() => points.value.map(p => formatTime(p.from, true) + ' · ' +
  selected.value.map(code => label(code) + ' ' + (p.counts[code] ?? 0)).join(' · ')))
const csv = computed(() => seriesRows(points.value, series.value.map(line=>({
  label:label(Number(line.id)), values:line.values,
})), t, formatTime))
defineExpose({ csv })
</script>
<template>
  <div class="register-chart">
    <div class="vm-bar">
      <label v-for="code in (editing ? [1,2,3,4,5,6] : selected)" :key="code" :style="{borderColor: colours[code-1]}">
        <input v-if="editing" type="checkbox" :checked="selected.includes(code)" :disabled="selected.length===1 && selected.includes(code)" @change="toggle(code)">
        {{ label(code) }} <b v-if="points.length">{{ points[index]?.counts[code] ?? 0 }}</b>
      </label>
    </div>
    <CdrPlot v-if="points.length" :points="points" :series="series" :maximum="Math.max(1,...series.flatMap(s=>s.values))"
             :labels="labels" :selected="index" @preview="i => { if (i != null) index = i }" @pin="index = $event" />
    <div v-else class="vm-empty">{{ t(failed ? 'Не удалось обновить панель. Повторите запрос.' : 'Загрузка…') }}</div>
  </div>
</template>
<style scoped>
.register-chart { overflow: auto; padding: 5px }
label { border-left: 5px solid; padding-left: 4px; font-size: 12px }
</style>
