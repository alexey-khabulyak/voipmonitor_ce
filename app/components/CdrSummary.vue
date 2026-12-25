<script setup lang="ts">
import { ChevronLeft, ChevronRight, ListFilter, X } from '@lucide/vue'
import { dimensions, isGroupDimension, summaryLabels, summaryValue, type Dimension } from '#shared/cdrSummary'
import type { JournalQuery } from '#shared/cdrLinks'
import type { TemplateValues } from '#shared/cdrTemplates'
import type { InternalApi } from 'nitropack/types'

const { t, locale } = useUiLanguage()
const props = defineProps<{
  side: 'calls' | 'addresses' | 'all', query: JournalQuery, groups: TemplateValues[], updated?: number, busy: boolean
}>()
const emit = defineEmits<{ close: [], select: [key: Dimension, value: string] }>()
const { can } = useAccess()
const available = dimensions.filter(key => !isGroupDimension(key) || can('directories'))
const options = props.side === 'all' ? available : props.side === 'calls' ? available.slice(0, 2) : available.slice(2)
const dimension = ref(options[0]!)
const page = ref(1)
const retry = ref(0)
const failed = ref(false)
type Summary = InternalApi['/api/calls/summary']['post']
const data = shallowRef<Summary>()
const resultSet = computed(() => {
  const { dtmfSequence, hours, from, to, page, size, sort, dir, ...common } = props.query
  const groups = props.groups.length ? props.groups : undefined
  const filters = groups ? common : { ...common, hours, from, to }
  return { dtmfSequence, body: { filters, groups } }
})
// Paging and sorting the journal replace the query object but not the summarised set.
const resultKey = computed(() => JSON.stringify(resultSet.value))
let running: AbortController | undefined
let outdated = false
async function load() {
  if (props.busy) return
  failed.value = false
  if (!props.updated) {
    data.value = undefined
    return
  }
  const controller = running = new AbortController()
  outdated = false
  const { dtmfSequence, body } = resultSet.value
  try {
    const result = await $fetch<Summary>('/api/calls/summary', {
      method: 'POST', signal: controller.signal,
      headers: dtmfSequence ? { 'x-cdr-dtmf': dtmfSequence } : {},
      body: { ...body, updated: props.updated, dimension: dimension.value, page: page.value },
    })
    if (controller.signal.aborted) return
    if (page.value > 1 && !result.rows.length) page.value = 1
    else data.value = result
  } catch {
    if (controller.signal.aborted) return
    data.value = undefined
    failed.value = true
  }
  running = undefined
  if (outdated) void load()
}
function restart() {
  running?.abort()
  running = undefined
  void load()
}
watch([dimension, resultKey], () => { page.value = 1 })
watch([dimension, page, resultKey], () => { data.value = undefined })
// A new grouping, page or result set replaces the request.
watch([dimension, page, retry, resultKey], restart)
// The journal polls every 5 seconds. A slower aggregate finishes first and is then repeated,
// so the panel keeps its rows and the server runs one summary query per panel.
watch([() => props.updated, () => props.busy], () => {
  if (running) outdated = true
  else void load()
}, { immediate: true })
onBeforeUnmount(() => running?.abort())

function label(value: string, reason: string | null) {
  const text = summaryValue(dimension.value, value, t)
  if (dimension.value !== 'summarySip' || !reason || value === 'missing') return text
  return reason.startsWith(text) ? reason : text + ' ' + reason
}
const percent = computed(() => new Intl.NumberFormat(locale.value, { style: 'percent', maximumFractionDigits: 1 }))
</script>

<template>
  <section class="breakdown" :aria-label="t('Сводка ·') + ' ' + t(summaryLabels[dimension])">
    <div class="strip">
      <button v-for="key in options" :key="key" class="tab" :aria-pressed="dimension === key"
              @click="dimension = key">{{ t(summaryLabels[key]) }}</button>
      <select v-model="dimension" class="control" :aria-label="t('Группировка')">
        <option v-for="key in options" :key="key" :value="key">{{ t(summaryLabels[key]) }}</option>
      </select>
      <div class="nav">
        <template v-if="data && data.pages > 1">
          <button :disabled="page === 1" :aria-label="t('Назад по сводке')" @click="page--"><ChevronLeft /></button>
          {{ page }} / {{ data.pages }}
          <button :disabled="page === data.pages" :aria-label="t('Вперёд по сводке')" @click="page++"><ChevronRight /></button>
        </template>
        <button v-if="side !== 'calls'" :aria-label="t('Скрыть сводки')" :title="t('Скрыть сводки')" @click="emit('close')"><X /></button>
      </div>
    </div>
    <div v-if="failed" class="message" role="alert">
      {{ t('Ошибка загрузки') }} <button class="action" @click="retry++">{{ t('Повторить') }}</button>
    </div>
    <div v-else-if="!updated && !busy" class="message">{{ t('Журнал недоступен') }}</div>
    <div v-else-if="!data || !data.rows.length" class="message" role="status">{{ data ? t('Нет звонков') : t('Загрузка…') }}</div>
    <div v-else class="scroll">
      <table>
        <thead>
          <tr>
            <th>{{ t(summaryLabels[dimension]) }}</th>
            <th>{{ t('Всего') }}</th><th>{{ t('Доля') }}</th><th class="extra">{{ t('С ответом') }}</th>
            <th :title="t('Сумма времени разговора, мин:с')">{{ t('Разговор') }}</th>
            <th :title="t('Среднее время разговора по звонкам с ответом, мин:с')">{{ t('Среднее') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in data.rows" :key="row.value">
            <td>
              <button :class="dimension === 'summarySip' && sipClass(Number(row.value))"
                      :title="t('Показать звонки ·') + ' ' + label(row.value, row.reason)"
                      :aria-label="t('Показать звонки ·') + ' ' + label(row.value, row.reason)"
                      :disabled="busy || query[dimension] === row.value"
                      @click="emit('select', dimension, row.value)">
                <ListFilter /><span>{{ label(row.value, row.reason) }}</span>
              </button>
            </td>
            <td>{{ row.calls }}</td>
            <td class="share"><i :style="{ width: 100 * row.calls / data.total + '%' }" />{{ percent.format(row.calls / data.total) }}</td>
            <td class="extra">{{ row.answered }}</td>
            <td>{{ duration(row.talk) }}</td><td>{{ duration(row.average) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.breakdown { flex: 1; min-width: 0; display: flex; flex-direction: column; container: breakdown / inline-size }
.breakdown + .breakdown { border-left: 1px solid #b6c8de }
.strip, .nav, button, .message { display: flex; align-items: center }
.strip { background: var(--ui-toolbar); border-bottom: 1px solid var(--ui-line); padding: 0 4px; white-space: nowrap }
.tab { height: 29px; padding: 0 9px; color: var(--ui-label); border-bottom: 2px solid transparent }
.tab[aria-pressed=true] { border-color: #2161bf; font-weight: 600; color: #1551ac }
button:hover:not(:disabled), tbody tr:hover { background: #e7f1ff }
button:focus-visible { outline-offset: -2px }
.strip select { display: none }
.nav { margin-left: auto; color: var(--ui-muted); gap: 3px }
.nav button { justify-content: center; width: 24px; height: 26px }
svg { flex: none; width: 14px; height: 14px }
.scroll { overflow: auto }
table { width: 100%; text-align: right; white-space: nowrap; border-spacing: 0 }
th, td { padding: 0 8px; height: 25px; border-bottom: 1px solid #e6ebf0 }
th { background: var(--ui-heading); position: sticky; top: 0; z-index: 1; color: var(--ui-label); font-weight: 600 }
th:first-child, td:first-child { text-align: left; width: 34%; max-width: 0 }
td button { color: #1959be; width: 100%; height: 100%; gap: 6px }
td button span { overflow: hidden; text-overflow: ellipsis }
td button:disabled svg { opacity: .4 }
.share { position: relative; isolation: isolate }
i { position: absolute; inset: 3px auto 3px 0; background: #e2efff; z-index: -1 }
.message { padding: 10px; gap: 8px; color: var(--ui-muted) }
@container breakdown (max-width: 630px) {
  .strip:has(.tab:nth-child(6)) .tab { display: none }
  .strip:has(.tab:nth-child(6)) select { display: block; margin: 3px }
}
@container breakdown (max-width: 490px) {
  .tab, .extra { display: none }
  .strip select { display: block; margin: 3px }
  .nav button { width: 32px; height: 32px }
  th, td { padding: 0 3px; height: 32px; font-size: 11px }
  td button { white-space: normal; gap: 3px; text-align: left; overflow-wrap: anywhere }
  td button svg { width: 12px }
  td button span { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical }
}
</style>
