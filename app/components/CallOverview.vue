<script setup lang="ts">
import type { CallRecord } from '~/utils/cdr'
import type { InternalApi } from 'nitropack/types'

const { t, locale } = useUiLanguage()
const props = defineProps<{ call: CallRecord, info: InternalApi['/api/calls/:id/overview']['get'] }>()
const { formatSensorTime, zoneLabel } = useTimeZone()
const timing = computed(() => props.info.timing)
const termination: Record<number, string> = {
  0: t('Без ответа'), 1: t('Ответ без BYE'), 2: t('BYE без подтверждения'), 3: t('BYE подтверждён'),
  100: t('Потери при захвате пакетов'), 101: t('Односторонняя сигнализация'), 102: t('Предел длительности'),
  103: t('Тайм-аут BYE'), 104: t('Тайм-аут RTP'), 105: t('Тайм-аут одностороннего SIP'),
  106: t('Ранний BYE'), 107: t('Нет 18x, 2xx и RTP'), 108: t('SIP без RTP и BYE'),
  109: t('Превышен лимит SIP или INVITE'), 110: t('Остановка сенсора'),
}
const estimatedSeconds = new Intl.NumberFormat(locale.value, { maximumFractionDigits: 6 })
const seconds = new Intl.NumberFormat(locale.value, { minimumFractionDigits: 3, maximumFractionDigits: 3 })
function offset(value: number | null, coarse = false) {
  return value == null ? '—' : '+' + (coarse ? estimatedSeconds.format(value / 1e6) : seconds.format(value / 1e6)) + ' ' + t('с')
}
function ms(value: number | null) {
  return value == null ? '—' : value.toLocaleString(locale.value, { maximumFractionDigits: 3 }) + ' ' + t('мс')
}
const end = computed(() => {
  const { calldate, callend } = props.call
  if (!callend) return '—'
  const full = formatSensorTime(callend, true)
  return full.split(',')[0] === formatSensorTime(calldate, true).split(',')[0]
    ? formatSensorTime(callend) : full.replace(',', '')
})
const phases = computed(() => {
  const { answer, progress, bye } = timing.value
  const stop = bye ?? (props.call.duration == null ? null : props.call.duration * 1e6)
  if (stop == null || stop <= 0 || (answer != null && answer > stop)) return []
  const setup = answer ?? stop
  const wait = Math.min(progress ?? setup, setup)
  return [
    { title: t('До прогресса'), width: wait / stop, color: '#91a5bd' },
    { title: t('Ожидание ответа'), width: (setup - wait) / stop, color: '#d99b37' },
    { title: t('Разговор'), width: (stop - setup) / stop, color: '#12977b' },
  ].filter(phase => phase.width > 0)
})
</script>

<template>
  <section class="overview" :aria-label="t('Ход звонка')">
    <div v-if="phases.length" class="track" aria-hidden="true">
      <span v-for="phase in phases" :key="phase.title" :title="phase.title"
            :style="{ width: phase.width * 100 + '%', background: phase.color }" />
    </div>
    <dl class="events">
      <div><dt>{{ timing.progressFromCdr ? t('PDD по CDR') : t('Прогресс 18x') }}</dt><dd>{{ offset(timing.progress, timing.progressFromCdr) }}</dd></div>
      <div :title="timing.estimated ? t('Оценка по длительности вызова и разговора') : t('От начала звонка до ответа на INVITE')"><dt>{{ t('Ответ') }}{{ timing.estimated ? ' ≈' : '' }}</dt><dd>{{ offset(timing.answer, timing.estimated) }}</dd></div>
      <div><dt>BYE</dt><dd>{{ offset(timing.bye) }}</dd></div>
      <div><dt>{{ t('Конец,') }} {{ zoneLabel }}</dt><dd>{{ end }}</dd></div>
    </dl>
    <dl class="delays">
      <div><dt>100 Trying</dt><dd>{{ ms(info.trying) }}</dd></div>
      <div><dt :title="t('Задержка ответа SIP, кроме 100 Trying')">SIP ≠ 100</dt><dd>{{ ms(info.response) }}</dd></div>
      <div><dt>{{ t('Первый RTP') }}</dt><dd>{{ offset(info.firstRtp == null ? null : info.firstRtp * 1e6, true) }}</dd></div>
      <div><dt>BYE → 200</dt><dd>{{ ms(timing.confirmation == null ? null : timing.confirmation / 1000) }}</dd></div>
    </dl>
    <dl class="ending">
      <div><dt>{{ t('Отбой') }}</dt><dd>{{ call.whohanged === 'caller' ? 'A' : call.whohanged === 'callee' ? 'B' : '—' }}</dd></div>
      <div v-if="info.bye != null"><dt>{{ t('Код') }} {{ info.bye }}</dt>
        <dd :class="{ failed: info.bye >= 100 || info.bye === 2 }">{{ termination[info.bye] ?? t('Неизвестный код') }}</dd>
      </div>
      <div v-if="info.sipCause != null || info.sipReason"><dt>{{ t('Причина SIP') }}</dt><dd>{{ info.sipCause }} {{ info.sipReason }}</dd></div>
      <div v-if="info.q850Cause != null || info.q850Reason"><dt>Q.850</dt><dd>{{ info.q850Cause }} {{ info.q850Reason }}</dd></div>
    </dl>
  </section>
</template>

<style scoped>
.overview { font-size: 12px; border-top: 1px solid var(--ui-line); overflow-wrap: anywhere }
.track { display: flex; height: 5px; background: var(--ui-heading) }
.events { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); padding: 5px 10px; gap: 4px }
.events dd { font-weight: 600 }
dt { color: var(--ui-muted) }
.delays, .ending { display: flex; flex-wrap: wrap; gap: 3px 14px; padding: 4px 10px; border-top: 1px solid var(--ui-line) }
.delays { justify-content: space-between; background: var(--ui-toolbar) }
.delays div, .ending div { display: flex; gap: 5px; align-items: baseline; min-width: 0 }
.delays dt, .ending dt { flex: none }
.ending dd { font-weight: 600 }
@container call-window (max-width: 580px) {
  .events, .delays { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); padding: 5px 8px; gap: 4px 8px }
  .delays div { justify-content: space-between; flex-wrap: wrap; gap: 2px }
  .delays div:nth-child(even) { padding-left: 6px; border-left: 1px solid var(--ui-line) }
  .ending { padding-inline: 8px }
}
</style>
