<script setup lang="ts">
import { ArrowLeft, GitMerge } from '@lucide/vue'
import type { InternalApi } from 'nitropack/types'
import { callFragment, type CallKey } from '#shared/cdrLinks'
import { combineFlows, type SipFlow } from '#shared/sipFlow'
import type { CallRecord } from '~/utils/cdr'

type Related = InternalApi['/api/calls/:id/legs']['get']
const props = defineProps<{ call: CallRecord, viewHash: string }>()
const { language, t } = useUiLanguage()
const { can, identity } = useAccess()
const masked = !!identity.value?.numberMask
const canCompare = !masked && can('sip')
const { formatSensorTime, zoneLabel } = useTimeZone()
const controller = new AbortController()
const { signal } = controller
const data = shallowRef<Related>()
const loading = ref(false)
const selected = ref<string[]>([])
const busy = ref(false)
const combined = shallowRef<SipFlow>()
const missing = ref<string[]>([])
const failed = ref<string[]>([])
const maxLegs = 4
const labels = {
  current: 'Текущее плечо', callId: 'Общий Call-ID', header: 'Общий заголовок',
  original: 'Исходный Call-ID',
  numbers: 'Оба номера', caller: 'Номер A и узел SIP', called: 'Номер B и узел SIP',
}
const groups = computed(() => [
  { title: '', rows: [{ ...props.call, reason: 'current' as const }] },
  { title: t('Совпадение по идентификатору'), rows: data.value?.matches ?? [] },
  { title: t('Возможные плечи · ±10 с'), rows: data.value?.candidates ?? [] },
])
const chosen = computed(() => [props.call, ...[...data.value?.matches ?? [], ...data.value?.candidates ?? []]
  .filter(row => selected.value.includes(callFragment(row)))])
function number(row: CallKey) {
  const duplicates = groups.value.some(group => group.rows.some(r => r.ID === row.ID && r.calldate !== row.calldate))
  return '#' + row.ID + (duplicates ? ' · ' + formatSensorTime(row.calldate, true) : '')
}
async function load() {
  loading.value = true
  try {
    data.value = await $fetch<Related>('/api/calls/' + props.call.ID + '/legs', {
      query: { date: props.call.calldate }, signal, retry: 0,
    })
    if (canCompare) selected.value = data.value.matches.slice(0, maxLegs - 1).map(row => callFragment(row))
  } catch { data.value = undefined }
  finally { loading.value = false }
}
async function compare() {
  if (!canCompare || busy.value || !selected.value.length) return
  busy.value = true
  missing.value = []
  failed.value = []
  const flows = []
  // Request one file at a time to leave capacity for other sensor operations.
  for (const row of chosen.value) {
    const leg = number(row)
    try {
      const flow = await $fetch<SipFlow>('/api/calls/' + row.ID + '/sip', {
        headers: { 'x-ui-language': language.value },
        query: { date: row.calldate }, signal, retry: 0,
      })
      if (flow.messages.length) flows.push({ leg, flow })
      else missing.value.push(leg)
    } catch (error) {
      // Only a capture the sensor does not have is missing. A busy server,
      // an unreachable sensor or an oversized file can be tried again.
      const status = (error as { statusCode?: number }).statusCode
      ;(status === 404 || status === 410 ? missing : failed).value.push(leg)
    }
    if (signal.aborted) return
  }
  combined.value = combineFlows(flows)
  busy.value = false
}
onMounted(load)
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <section class="legs" :aria-label="t('Плечи')">
    <div v-if="loading" class="bar" role="status">{{ t('Поиск связанных плеч…') }}</div>
    <div v-else-if="!data" class="bar" role="alert">
      {{ t('Не удалось получить список плеч.') }} <button class="action" @click="load">{{ t('Повторить') }}</button>
    </div>
    <template v-else-if="combined">
      <div class="bar">
        <button class="action" @click="combined = undefined"><ArrowLeft :size="14" />{{ t('К списку плеч') }}</button>
        <strong>{{ t('Общая диаграмма SIP') }}</strong>
        <span>{{ chosen.map(number).join(' · ') }}</span>
      </div>
      <p v-if="missing.length" class="warning" role="status">{{ t('Нет доступных сообщений SIP для CDR') }} {{ missing.join(', ') }}</p>
      <p v-if="failed.length" class="warning" role="alert">{{ t('Не удалось получить сообщения SIP для CDR') }} {{ failed.join(', ') }}.
        <button class="action" type="button" :disabled="busy" @click="compare">{{ t('Повторить') }}</button></p>
      <LazyCallSipFlow v-if="combined.messages.length" :id="call.ID" :date="call.calldate" :sdp="false" :combined="combined" />
    </template>
    <template v-else>
      <div v-if="canCompare" class="bar">
        <button class="action primary" :disabled="busy || !selected.length" @click="compare">
          <GitMerge :size="14" /> {{ busy ? t('Загрузка SIP…') : t('Общая диаграмма SIP') }}
        </button>
        <strong>{{ t('Выбрано плеч') }} {{ chosen.length }} / {{ maxLegs }}</strong>
        <span>{{ t('Сравнение не изменяет записи CDR.') }}</span>
      </div>
      <div class="list">
        <table :aria-label="t('Плечи')">
          <thead><tr>
            <th>CDR</th><th>{{ t('Начало,') }} {{ zoneLabel }}</th><th>A → B</th>
            <th>{{ t('Длительность') }}</th><th>SIP</th><th>{{ t('Основание') }}</th><th v-if="!masked">Call-ID</th>
          </tr></thead>
          <tbody v-for="group in groups" :key="group.title">
            <tr v-if="group.title && group.rows.length"><th class="group" :colspan="masked ? 6 : 7" scope="rowgroup">{{ group.title }} · {{ group.rows.length }}</th></tr>
            <tr v-for="row in group.rows" :key="callFragment(row)" class="leg">
              <td>
                <input v-if="canCompare && row.reason === 'current'" type="checkbox" checked disabled :aria-label="t('Текущее плечо')">
                <input v-else-if="canCompare" v-model="selected" type="checkbox" :value="callFragment(row)" :aria-label="t('Сравнить CDR') + ' ' + number(row)"
                       :disabled="busy || (chosen.length >= maxLegs && !selected.includes(callFragment(row)))">
                <strong v-if="row.reason === 'current'">#{{ row.ID }}</strong>
                <NuxtLink v-else replace :to="{ hash: callFragment(row, viewHash) }" :aria-label="t('Открыть CDR') + ' ' + number(row)">#{{ row.ID }}</NuxtLink>
              </td>
              <td>{{ formatSensorTime(row.calldate, true).replace(',', '') }}</td>
              <td>{{ row.caller || '—' }} → {{ row.called || '—' }}</td>
              <td>{{ duration(row.duration) }}</td>
              <td :class="sipClass(row.lastSIPresponseNum)">{{ row.lastSIPresponseNum || '—' }}</td>
              <td>{{ t(labels[row.reason]) }}</td>
              <td v-if="!masked">{{ row.callId || '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="data.limited" class="warning" role="status">{{ t('Достигнут лимит поиска. Список плеч может быть неполным.') }}</p>
      <p v-else-if="!data.matches.length && !data.candidates.length" class="note" role="status">{{ t('Других плеч не найдено.') }}</p>
      <p v-if="data.candidates.length" class="note">{{ t(canCompare ? 'Возможные плечи найдены по номерам и времени. Проверьте их перед выбором.' : 'Возможные плечи найдены по номерам и времени. Связь не подтверждена.') }}</p>
    </template>
  </section>
</template>

<style scoped>
.legs { color: var(--ui-label); background: white; font-size: 12px; min-width: 0; overflow-wrap: anywhere }
.bar { display: flex; align-items: center; gap: 5px 12px; flex-wrap: wrap; padding: 5px 9px; background: var(--ui-toolbar); border-bottom: 1px solid var(--ui-line) }
.bar span, .note { color: var(--ui-muted) }
.bar button { display: inline-flex; gap: 5px; align-items: center }
.list { overflow: auto; min-height: 100px; max-height: 54dvh }
table { border-collapse: collapse; width: 100%; text-align: left; font-size: inherit }
th, td { padding: 4px 8px; border-bottom: 1px solid var(--ui-line) }
thead { position: sticky; top: 0; background: var(--ui-heading); z-index: 1 }
th, strong { font-weight: 600 }
th, td:first-child, td:nth-child(2), td:nth-child(6) { white-space: nowrap }
td:nth-child(3), td:nth-child(7) { min-width: 135px; max-width: 240px }
.group { background: #f0f5fb; color: #355370; text-align: left }
.leg:hover { background: #f4f8ff }
input { vertical-align: middle; margin-right: 7px; accent-color: #2161bf }
a { color: #1551ac; text-decoration: underline; text-underline-offset: 2px }
.warning, .note { padding: 6px 9px }
.warning { background: #fff7e2; color: #794700 }
:global(.call-details.flow-sized .legs) { display: flex; flex-direction: column; min-height: 0; flex: 1 }
:global(.call-details.flow-sized .legs .list) { max-height: none }
@container call-window (max-width: 760px) {
  table, tbody { display: block }
  thead { display: none }
  tr { display: grid; grid-template-columns: auto 1fr auto auto; border-bottom: 1px solid var(--ui-line); padding: 3px 0 }
  tr:has(.group) { display: block; padding: 0 }
  .group { display: block; white-space: normal }
  td { padding: 2px 6px; border: 0 }
  td:nth-child(2) { grid-column: 2 / -1; white-space: normal }
  td:nth-child(3) { grid-column: 1 / 3; min-width: 0; max-width: none }
  td:nth-child(6), td:last-child { grid-column: 1 / -1; white-space: normal; color: var(--ui-muted); max-width: none }
  td:nth-child(7)::before { content: 'Call-ID · ' }
}
</style>
