<script setup lang="ts">
import { directions } from '#shared/rtp'

const { t, locale, decimal } = useUiLanguage()
const props = defineProps<{ id: string, date: string }>()
const { data, status, execute, clear } = useFetch(`/api/calls/${props.id}/rtp`, {
  query: { date: props.date }, immediate: false, retry: 0,
})

onBeforeUnmount(() => clear())

function toggle(event: Event) {
  if ((event.target as HTMLDetailsElement).open && status.value === 'idle') void execute()
}

function metric(value: number | null, scale = 10) {
  return value == null ? '—' : (value / scale).toLocaleString(locale.value, { maximumFractionDigits: 3 })
}
</script>

<template>
  <details @toggle="toggle">
    <summary>{{ t('Потоки RTP') }}<span v-if="data"> · {{ data.length }}</span></summary>
    <p v-if="status === 'idle' || status === 'pending'" role="status">{{ t('Загрузка потоков…') }}</p>
    <p v-else-if="status === 'error'" role="alert">
      {{ t('Не удалось загрузить RTP.') }} <button class="action" @click="execute()">{{ t('Повторить') }}</button>
    </p>
    <p v-else-if="!data?.length" role="status">{{ t('Нет сохранённых потоков с принятыми пакетами.') }}</p>
    <div v-for="(row, index) in data" v-else :key="index" class="stream">
      <div class="route">
        <b>{{ row.direction === 4 ? directions.rtpA : row.direction === 8 ? directions.rtpB : '—' }}</b>
        <span><HostAddress :address="row.source" :port="row.sport" :resolved="row.sourceLabel" show-port /> → <HostAddress :address="row.destination" :port="row.dport" :resolved="row.destinationLabel" show-port /></span>
        <span>{{ codecName(row.payload) }}</span>
        <span>SSRC {{ row.ssrc ?? '—' }}</span>
      </div>
      <dl>
        <div><dt>{{ t('Принято') }}</dt><dd>{{ row.received }}</dd></div>
        <div><dt>{{ t('Потеряно') }}</dt><dd>{{ row.loss ?? '—' }}</dd></div>
        <div><dt>{{ t('Потери, %') }}</dt><dd>{{ metric(row.packet_loss_perc_mult1000, 1000) }}</dd></div>
        <div><dt>MOS</dt><dd>{{ mos(row.mos, decimal) }}</dd></div>
        <div><dt>{{ t('Джиттер ср., мс') }}</dt><dd>{{ metric(row.avgjitter_mult10) }}</dd></div>
        <div><dt>{{ t('Джиттер макс., мс') }}</dt><dd>{{ metric(row.maxjitter_mult10) }}</dd></div>
      </dl>
    </div>
  </details>
</template>

<style scoped>
details { border-bottom: 1px solid var(--ui-line); font-size: 12px }
summary { cursor: pointer; color: #1551ac; padding: 5px 10px; font-weight: 600 }
summary:hover { background: var(--ui-toolbar) }
summary:focus-visible { outline: 2px solid #75a8ff; outline-offset: -2px }
.route, dl { display: flex; flex-wrap: wrap; gap: 2px 10px; align-items: center }
.route { background: var(--ui-heading); padding: 4px 10px; border-block: 1px solid var(--ui-line); overflow-wrap: anywhere }
.route b { color: var(--ui-label) }
.route span:last-child { margin-left: auto; color: var(--ui-muted) }
dl, p { padding: 5px 10px; justify-content: space-between }
dt, p { color: var(--ui-muted) }
dd { font-weight: 600 }
@container call-window (max-width: 520px) {
  dl { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px }
  .route span:first-of-type { order: 2; width: 100% }
  summary { padding-block: 8px }
}
</style>
