<script setup lang="ts">
import { gridLabels, sortGrid, gridRows } from '~/lib/panel-data'
import { summaryLabels } from '#shared/cdrSummary'
import { gridGroups, gridMetrics, initialGrid, type GridConfig, type DashboardRange } from '#shared/dashboard'
const { t, locale } = useUiLanguage()
const props = defineProps<{ range: DashboardRange, updated?: number, editing: boolean }>()
const model = defineModel<GridConfig>()
const config = computed(() => model.value ?? initialGrid())
const labels = computed(() => gridLabels(t))
type Column = GridConfig['sort']
function toggle(key: Column) {
  const { columns, sort } = config.value
  const next = columns.includes(key) ? columns.filter(c => c !== key) : [...columns, key]
  if (next.length) model.value = { ...config.value, columns: next, sort: next.includes(sort) ? sort : next[0]! }
}
const group = computed({ get: () => config.value.group,
  set: (group: GridConfig['group']) => { model.value = { ...config.value, group } } })
function sort(key: Column) {
  model.value = { ...config.value, sort: key, descending: config.value.sort !== key || !config.value.descending }
}
const rows = shallowRef<Array<Record<Column, number | null> & { key:string }>>([])
const failed = ref(false)
const pending = ref(true)
watch([group, () => props.range, () => props.updated], async ([key, range], old, cleanup) => {
  const request = new AbortController()
  cleanup(() => request.abort())
  // An automatic refresh changes only the window. Keep the last result on
  // screen until the new one arrives, like the rest of the dashboard.
  if (key !== old?.[0]) rows.value = []
  failed.value = false
  pending.value = true
  try {
    const data = await $fetch('/api/dashboard-grid', { method:'POST', body:{ group:key, range }, signal:request.signal })
    if (!request.signal.aborted) rows.value = data
  } catch {
    if (request.signal.aborted) return
    rows.value = []
    failed.value = true
  }
  finally { if (!request.signal.aborted) pending.value = false }
}, { immediate: true })
const sorted = computed(() => sortGrid(rows.value,config.value))
const value = (n: number | null) => n == null ? '—' : Number(n).toLocaleString(locale.value)
const csv = computed(() => gridRows(sorted.value,config.value,t))
defineExpose({ csv })
</script>
<template>
  <div class="cdr-grid">
    <div v-if="editing" class="vm-bar">
      <select class="control" v-model="group" :aria-label="t('Группировка')">
        <option v-for="key in gridGroups" :key="key" :value="key">{{ t(summaryLabels[key]) }}</option>
      </select>
      <label v-for="key in gridMetrics" :key="key">
        <input type="checkbox" :checked="config.columns.includes(key)" :disabled="config.columns.length === 1 && config.columns.includes(key)"
               @change="toggle(key)"> {{ labels[key] }}
      </label>
    </div>
    <div v-if="!rows.length" class="vm-empty">{{ t(pending ? 'Загрузка…' : failed ? 'Не удалось обновить панель. Повторите запрос.' : 'Нет данных') }}</div>
    <table v-else>
      <thead><tr><th>{{ t(summaryLabels[group]) }}</th>
        <th v-for="key in config.columns" :key="key"><button @click="sort(key)">{{ labels[key] }}
          {{ key === config.sort ? (config.descending ? '↓' : '↑') : '' }}</button></th></tr></thead>
      <tbody><tr v-for="row in sorted" :key="row.key"><td>{{ row.key === 'missing' ? '—' : row.key }}</td>
        <td v-for="key in config.columns" :key="key">{{ value(row[key]) }}</td></tr></tbody>
    </table>
  </div>
</template>
<style scoped>
.cdr-grid { overflow: auto; max-height: 390px; font-size: 12px }
.cdr-grid table { display: table; width: 100%; table-layout: auto; border-collapse: collapse }
.cdr-grid thead { display: table-header-group; position: sticky; top: 0; width: auto; height: auto; overflow: visible; clip-path: none }
.cdr-grid tbody { display: table-row-group }
.cdr-grid tbody tr { display: table-row }
.cdr-grid td, .cdr-grid th { display: table-cell; white-space: nowrap; padding: 4px 7px; border-bottom: 1px solid var(--ui-line) }
.cdr-grid td, .cdr-grid th { text-align: right }
.cdr-grid td:first-child, .cdr-grid th:first-child { text-align: left }
th { position: sticky; top: 0; background: var(--ui-heading) }
</style>
