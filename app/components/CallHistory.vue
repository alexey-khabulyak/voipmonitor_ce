<script setup lang="ts">
import { ChevronLeft, ChevronRight } from '@lucide/vue'
import { NuxtLink } from '#components'
import { callFragment, type CallKey } from '#shared/cdrLinks'
import type { CallRecord } from '~/utils/cdr'

const props = defineProps<{ call: CallRecord, viewHash: string }>()
const { t } = useUiLanguage()
const { formatSensorTime, sensorTime, zoneLabel } = useTimeZone()
const previous = window.history.state?.cdrHistory
const saved = previous?.key === callFragment(props.call) ? previous : null
const side = ref<'a' | 'b' | 'pair'>(saved?.side ?? (props.call.caller ? 'a' : 'b'))
const days = ref<string>(saved?.days ?? '7')
// Use the same end second for the list, chart, pagination and return from a linked CDR.
const asOf: string = saved?.asOf ?? new Date().toISOString().slice(0, 19) + 'Z'
const age = Date.parse(asOf) - sensorTime(props.call.calldate)
const period = ref<'recent' | 'around' | 'before'>(saved?.period ?? (age > 7 * 86400000 ? 'around' : 'recent'))
const current = (row: CallKey) => row.ID === props.call.ID && row.calldate === props.call.calldate
const page = ref<number>(saved?.page ?? 1)
const metric = ref<'calls' | 'asr' | 'acd'>(saved?.metric ?? 'calls')
const expanded = ref<boolean>(saved?.expanded ?? true)
const choices = [
  { id: 'a', label: 'A · ' + (props.call.caller || '—'), disabled: !props.call.caller },
  { id: 'b', label: 'B · ' + (props.call.called || '—'), disabled: !props.call.called },
  { id: 'pair', label: 'A ↔ B', disabled: !props.call.caller || !props.call.called },
] as const
const { data, status, refresh, clear } = useFetch(`/api/calls/${props.call.ID}/history` as const, {
  query: { date: props.call.calldate, side, days, period, asOf, page }, retry: 0,
})
onBeforeUnmount(() => clear())
function remember() {
  const cdrHistory = { key: callFragment(props.call), side: side.value, days: days.value, page: page.value,
    period: period.value, asOf, metric: metric.value, expanded: expanded.value }
  window.history.replaceState({ ...window.history.state, cdrHistory }, '')
}
</script>

<template>
  <section class="history">
    <div class="bar">
      <button v-for="choice in choices" :key="choice.id" class="action"
              :aria-pressed="side === choice.id" :disabled="choice.disabled"
              @click="side = choice.id; page = 1">{{ choice.label }}</button>
      <select v-model="days" class="control" :aria-label="t('Длительность периода')" @change="page = 1">
        <option value="1">{{ t('1 день') }}</option>
        <option value="7">{{ t('7 дней') }}</option>
        <option value="30">{{ t('30 дней') }}</option>
      </select>
      <select v-model="period" class="control" :aria-label="t('Период')" @change="page = 1">
        <option value="recent">{{ t('До текущего момента') }}</option>
        <option value="around">{{ t('Вокруг звонка') }}</option>
        <option value="before">{{ t('До звонка') }}</option>
      </select>
      <div class="paging">
        <button class="action" :disabled="page === 1 || status === 'pending'" :aria-label="t('Назад')" @click="page--"><ChevronLeft :size="14" /></button>
        {{ page }}
        <button class="action" :disabled="!data?.more || status !== 'success'" :aria-label="t('Далее')" @click="page++"><ChevronRight :size="14" /></button>
      </div>
    </div>
    <CallHistoryStats v-model:metric="metric" v-model:expanded="expanded" :call="call" :days="days" :side="side"
                      :period="period" :as-of="asOf" />
    <div v-if="status === 'error'" class="message" role="alert">
      {{ t('История звонков недоступна.') }}
      <button class="action" @click="refresh()">{{ t('Повторить') }}</button>
    </div>
    <div v-else-if="!data || status === 'pending'" class="message" role="status">{{ t('Загрузка истории…') }}</div>
    <template v-else>
      <div class="message range">{{ formatSensorTime(data.from, true) }} – {{ formatSensorTime(data.to, true) }} {{ zoneLabel }} · {{ t('Оба направления') }}</div>
      <div v-if="!data.rows.length" class="message">{{ t('За этот период звонков нет.') }}</div>
      <template v-else>
        <div class="line head"><span>CDR</span><span>{{ t('Начало,') }} {{ zoneLabel }}</span><span>{{ t('Откуда · A') }}</span><span>{{ t('Куда · B') }}</span><span>SIP</span><span>{{ t('Длительность') }}</span></div>
        <component :is="current(row) ? 'div' : NuxtLink" v-for="row in data.rows" :key="callFragment(row)" class="line entry"
                   v-bind="current(row) ? { 'aria-current': 'true' } : { to: { hash: callFragment(row, viewHash), state: { cdrOverlay: true } } }"
                   @click.capture="!current(row) && remember()">
          <strong>#{{ row.ID }} <small v-if="current(row)">{{ t('Открыт') }}</small></strong><time>{{ formatSensorTime(row.calldate, true) }}</time>
          <span class="caller">{{ row.caller || '—' }}</span><span class="called">{{ row.called || '—' }}</span>
          <span :class="sipClass(row.lastSIPresponseNum)">{{ row.lastSIPresponseNum || '—' }}</span>
          <span class="elapsed">{{ duration(row.duration) }}</span>
        </component>
      </template>
    </template>
  </section>
</template>

<style scoped>
.history { font-size: 12px; font-variant-numeric: tabular-nums }
.bar, .paging { display: flex; align-items: center; gap: 5px }
.bar { padding: 6px 9px; flex-wrap: wrap; background: var(--ui-toolbar); border-bottom: 1px solid var(--ui-line) }
.bar > button { height: auto; min-height: 28px; padding-block: 4px; max-width: 100%; overflow-wrap: anywhere; white-space: normal }
.bar button[aria-pressed=true] { border-color: #80a9de; background: #e7f1ff; color: #1551ac }
.bar select { width: auto }
.paging { margin-left: auto }
.message { padding: 8px 10px; color: var(--ui-muted) }
.range { padding-block: 5px; font-size: 11px }
.line { display: grid; align-items: center; gap: 6px; grid-template-columns: minmax(52px,.65fr) 158px 1fr 1fr 40px 98px;
  padding: 4px 10px; border-bottom: 1px solid var(--ui-line); overflow-wrap: anywhere; min-height: 26px }
.head { background: var(--ui-heading); color: var(--ui-label); font-weight: 600 }
.entry strong { color: #1551ac }
.entry[aria-current=true] { background: #e7f1ff; box-shadow: inset 3px 0 #205eb8 }
.entry small { font-size: 10px; font-weight: 500 }
.entry:hover { background: #e7f1ff }
.entry:focus-visible { outline-offset: -2px }
.elapsed, .head span:last-child { text-align: right }
@container call-window (max-width: 620px) {
  .head { display: none }
  .line { grid-template-columns: minmax(46px, max-content) 1fr auto; gap: 3px 6px; padding: 6px }
  .entry small { display: block }
  .caller, .called { grid-column: 1 / 3 }
  .caller::before { content: 'A · '; color: var(--ui-muted) }
  .called::before { content: 'B · '; color: var(--ui-muted) }
  .entry span:nth-child(5) { grid-row: 1; grid-column: 3; text-align: right }
  .elapsed { grid-row: 2; grid-column: 3 }
  .bar .action, .bar select { min-height: 34px }
}
</style>
