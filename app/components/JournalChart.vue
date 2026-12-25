<script setup lang="ts">
import { X } from '@lucide/vue'
import type { JournalQuery } from '#shared/cdrLinks'
import type { TemplateValues } from '#shared/cdrTemplates'
import type { InternalApi } from 'nitropack/types'
import { metricNames } from '~/lib/chart-preferences'
const { t } = useUiLanguage()
const { zone } = useTimeZone()
const props = defineProps<{ query: JournalQuery, groups: TemplateValues[], updated?: number, busy: boolean }>()
defineEmits<{ close: [] }>()
const metrics = ['calls', 'answered', 'cps', 'asr', 'acd', 'pdd'] as const
const metric = ref<typeof metrics[number]>('calls')
const points = shallowRef<InternalApi['/api/calls/chart-panel']['post']>()
const failure = ref('')
const key = computed(() => {
  const { page, size, dir, sort, dtmfSequence, hours, from, to, ...common } = props.query
  const groups = props.groups.length ? props.groups : undefined
  return JSON.stringify({ zone:zone.value, dtmfSequence, groups, filters: groups ? common : { ...common, hours, from, to } })
})
watch([key, () => props.updated, () => props.busy], async ([json, updated, busy], old, cleanup) => {
  if (json !== old[0] || !updated) points.value = undefined
  // Without a journal there is nothing to follow. Say so instead of waiting forever.
  failure.value = !updated && !busy ? 'Журнал недоступен' : ''
  if (!updated || busy) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  const { dtmfSequence, ...body } = JSON.parse(json)
  failure.value = ''
  try {
    const data = await $fetch<InternalApi['/api/calls/chart-panel']['post']>('/api/calls/chart-panel', { method: 'POST', signal: controller.signal,
      headers: dtmfSequence ? { 'x-cdr-dtmf': dtmfSequence } : {}, body: { ...body, updated } })
    if (!controller.signal.aborted) points.value = data
  } catch (e) {
    if (controller.signal.aborted) return
    points.value = undefined
    failure.value = (e as { statusCode?: number }).statusCode === 413 ? 'Для графика выберите период до 31 суток.' : 'Не удалось построить график. Повторите запрос.'
  }
}, { immediate: true })
</script>
<template>
  <aside class="journal-chart">
    <div class="vm-bar">
      <b>{{ t('Графики') }}</b>
      <select v-model="metric" class="control" :aria-label="t('Показатель')">
        <option v-for="m in metrics" :key="m" :value="m">{{ t(metricNames[m]) }}</option>
      </select>
      <button class="action" :aria-label="t('Закрыть')" @click="$emit('close')"><X :size="14" /></button>
    </div>
    <CompactTimeline v-if="points" :points="points" :metric="metric" />
    <p v-else>{{ t(failure || 'Загрузка…') }}</p>
  </aside>
</template>
<style scoped>
.journal-chart { container-type: inline-size; flex: 0 0 36%; min-width: 0; overflow: auto; border-left: 1px solid var(--ui-line); padding: 4px }
.vm-bar { display: flex; gap: 5px; align-items: center; flex-wrap: wrap }
.journal-chart .control { width: auto; min-width: 0; flex: 1 }
button { margin-left: auto }
@container (max-width: 850px) { .journal-chart { flex-basis: 48%; border-top: 1px solid var(--ui-line) } }
</style>
