<script setup lang="ts">
import { ChevronLeft, ChevronRight } from '@lucide/vue'
import { jitterMs, lossPercent, reportedStream, type RtcpCapture } from '#shared/rtcp'
import { directions } from '#shared/rtp'

const props = defineProps<{ id: string, date: string }>()
const { t, locale, decimal } = useUiLanguage()
const { formatTime, zoneLabel } = useTimeZone()
const options = { query: { date: props.date }, retry: 0 }
const summary = useFetch(`/api/calls/${props.id}/rtcp-summary`, options)
const capture = useFetch<RtcpCapture>(`/api/calls/${props.id}/rtcp`, options)
const { data: totals, error: summaryError } = summary
const { data, error } = capture
onBeforeUnmount(() => {
  capture.clear()
  summary.clear()
})

const number = new Intl.NumberFormat(locale.value, { maximumFractionDigits: 3 })
const metric = (n?: number | null, scale = 1) => n == null ? '—' : number.format(n / scale)
const fraction = (n?: number | null, scale = 1) => n == null ? '—' : metric(lossPercent(n / scale))
const direction = (n?: number | null) => n === 4 ? directions.rtpA : n === 8 ? directions.rtpB : '—'
const time = (us: number) => formatTime(us / 1000) + decimal.value + String(Math.floor(us / 1000) % 1000).padStart(3, '0')
const sides = computed(() => totals.value?.sides.map(side => {
  const stream = totals.value!.streams.find(s => s.primary && s.direction === side.direction)
  return {
    ...side, stream, sensorJitter: metric(stream?.jitter, 10) + ' / ' + metric(stream?.peak, 10),
    rtcpJitter: metric(side.jitter, 10) + ' / ' + metric(side.peak),
    rtcpLoss: fraction(side.fraction, 10) + ' / ' + fraction(side.maxFraction),
    rtt: metric(side.roundTrip, 10) + ' / ' + metric(side.maxRoundTrip, 10),
  }
}))
const rows = computed(() => (data.value?.reports ?? []).map(report => {
  const stream = reportedStream(report, totals.value?.streams ?? [])
  const jitter = report.block && stream ? jitterMs(report.block.jitter, stream.payload) : null
  return { report, stream, jitter }
}))
const filter = ref('all')
const page = ref(1)
const size = 25
const filtered = computed(() => rows.value.filter(({ report, stream }) =>
  filter.value === 'all' || (filter.value === 'sent' ? !report.block :
    filter.value === 'unknown' ? report.block && direction(stream?.direction) === '—' : stream?.direction === Number(filter.value))))
const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / size)))
const visible = computed(() => filtered.value.slice((page.value - 1) * size, page.value * size))
watch(filter, () => { page.value = 1 })
watch(pages, n => { page.value = Math.min(page.value, n) })
const problem = computed(() => {
  switch (error.value?.statusCode) {
    case 404: return t('На сенсоре нет файла RTP для этого звонка.')
    case 415: case 422: return t('Сенсор не смог прочитать файл захвата.')
    case 429: return t('Сервер занят')
    default: return t('Не удалось получить отчёты RTCP.')
  }
})
</script>

<template>
  <section class="rtcp" :aria-label="t('Отчёты RTCP')">
    <h3>{{ t('Основные потоки') }} · CDR</h3>
    <p v-if="summaryError" role="alert">
      {{ t('Сводка RTCP недоступна.') }}
      <button class="action" @click="summary.execute()">{{ t('Повторить') }}</button>
    </p>
    <p v-else-if="!sides" role="status">{{ t('Загрузка…') }}</p>
    <template v-else>
      <table class="comparison" :aria-label="t('Сенсор и получатель')">
        <thead>
          <tr><th>{{ t('Параметр') }}</th>
            <th v-for="s in sides" :key="s.direction" scope="col">
              {{ direction(s.direction) }} <span v-if="s.stream"> · {{ codecName(s.stream.payload) }}</span>
              <small>SSRC {{ s.stream?.ssrc ?? '—' }}</small>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr><th scope="row">{{ t('Потеряно') }} · {{ t('Сенсор') }}</th>
            <td v-for="s in sides" :key="s.direction">{{ metric(s.stream?.lost) }}</td></tr>
          <tr><th scope="row">{{ t('Потеряно') }} · RTCP</th>
            <td v-for="s in sides" :key="s.direction" :class="{ failed: (s.lost ?? 0) > 0 }">{{ metric(s.lost) }}</td></tr>
          <tr><th scope="row">{{ t('Потери, %') }} · RTCP</th>
            <td v-for="s in sides" :key="s.direction">{{ s.rtcpLoss }}</td></tr>
          <tr><th scope="row">{{ t('Джиттер, мс') }} · {{ t('Сенсор') }}</th>
            <td v-for="s in sides" :key="s.direction">{{ s.sensorJitter }}</td></tr>
          <tr><th scope="row">{{ t('Джиттер, мс') }} · RTCP</th>
            <td v-for="s in sides" :key="s.direction">{{ s.rtcpJitter }}</td></tr>
          <tr><th scope="row">{{ t('Задержка RTT, мс') }}</th>
            <td v-for="s in sides" :key="s.direction">{{ s.rtt }}</td></tr>
        </tbody>
      </table>
      <p class="note">{{ t('Пары значений — среднее / максимум. RTCP отражает измерения получателя. Прочерк означает отсутствие данных.') }}</p>
    </template>
    <div class="toolbar">
      <h3>{{ t('Отчёты RTCP') }} · PCAP · {{ zoneLabel }}<span v-if="data"> · {{ filtered.length }}</span></h3>
      <select v-if="rows.length" v-model="filter" class="control" :aria-label="t('Фильтр отчётов')">
        <option value="all">{{ t('Все отчёты') }}</option>
        <template v-if="totals">
          <option value="4">{{ directions.rtpA }}</option>
          <option value="8">{{ directions.rtpB }}</option>
          <option value="unknown">{{ t('Без привязки') }}</option>
        </template>
        <option value="sent">{{ t('Без блока приёма') }}</option>
      </select>
      <div v-if="pages > 1" class="pages">
        <button class="action" :disabled="page === 1" :aria-label="t('Назад')" @click="page--"><ChevronLeft :size="14" /></button>
        {{ page }} {{ t('из') }} {{ pages }}
        <button class="action" :disabled="page === pages" :aria-label="t('Далее')" @click="page++"><ChevronRight :size="14" /></button>
      </div>
    </div>
    <p v-if="error" role="alert">{{ problem }} <button class="action" @click="capture.execute()">{{ t('Повторить') }}</button></p>
    <p v-else-if="!data" role="status">{{ t('Загрузка отчётов RTCP…') }}</p>
    <template v-else>
      <p v-if="data.partial || data.skipped || data.limited" class="warning" role="status">
        {{ t('Неполный захват.') }}
        <span v-if="data.skipped">{{ t('Пропущено кадров —') }} {{ data.skipped }}. </span>
        <span v-if="data.limited">{{ t('Показаны первые 2000 строк.') }}</span>
      </p>
      <p v-if="!visible.length" role="status">{{ rows.length ? t('Совпадений не найдено') : t('В захвате нет отчётов SR или RR.') }}</p>
      <template v-else>
        <div class="grid-row heading">
          <span>{{ t('Время') }}</span><span>{{ t('Тип') }}</span><span>RTP</span>
          <span>SSRC</span><span>{{ t('Потеряно') }}</span><span>{{ t('Потери, %') }}</span><span>{{ t('Джиттер, мс') }}</span>
        </div>
        <details v-for="({ report, stream, jitter }, i) in visible" :key="[page,filter,report.time,i].join('-')">
          <summary class="grid-row">
            <span>{{ time(report.time) }}</span><b>{{ report.type }}</b>
            <span>{{ direction(stream?.direction) }}</span>
            <span>{{ report.block?.ssrc ?? '—' }}</span>
            <span :class="{ failed: (report.block?.lost ?? 0) > 0 }"><small>{{ t('Потеряно') }} </small>{{ metric(report.block?.lost) }}</span>
            <span><small>{{ t('Потери, %') }} </small>{{ fraction(report.block?.fraction) }}</span>
            <span><small>{{ t('Джиттер, мс') }} </small>{{ metric(jitter) }}</span>
          </summary>
          <div class="info">
            <span>RTCP <HostAddress :address="report.source" :port="report.sport" show-port /> → <HostAddress :address="report.destination" :port="report.dport" show-port /></span>
            <span>{{ t('SSRC отправителя') }} {{ report.sender }}</span>
            <span v-if="report.sent != null">{{ t('Отправлено пакетов') }} {{ report.sent }}</span>
            <template v-if="report.block">
              <span v-if="!totals">{{ summaryError ? t('Сводка RTCP недоступна.') : t('Загрузка…') }}</span>
              <strong v-else-if="!stream" class="redirect">{{ t('Без привязки') }}</strong>
              <span v-else>RTP · {{ codecName(stream.payload) }}</span>
              <span>{{ t('Последний номер пакета') }} {{ report.block.sequence }}</span>
              <span>{{ t('Джиттер, такты') }} {{ report.block.jitter }}</span>
              <span>DLSR, {{ t('мс') }} {{ metric(report.block.delay == null ? null : report.block.delay * 1000 / 65536) }}</span>
            </template>
            <span v-else>{{ t('Без блока приёма') }}</span>
          </div>
        </details>
        <p class="note">{{ t('Направление и SSRC относятся к потоку RTP. Потери указаны в пакетах с начала потока и в процентах за интервал отчёта. Нажмите строку для подробностей.') }}</p>
      </template>
    </template>
  </section>
</template>

<style scoped>
.rtcp { font-size: 12px; color: var(--ui-label); overflow-wrap: anywhere }
h3 { font-weight: 600 }
.rtcp > h3, .toolbar, .note { background: var(--ui-toolbar) }
.rtcp > h3, .toolbar, p, th, td, .grid-row, .info { padding: 4px 10px; border-bottom: 1px solid var(--ui-line) }
table { table-layout: fixed; white-space: normal; font-size: inherit; border-collapse: collapse }
th, td { font-size: inherit; border-right: 1px solid var(--ui-line) }
th:first-child { width: 30% }
thead th, .heading { font-weight: 600; background: var(--ui-heading) }
thead small { font-size: inherit; font-weight: 400; margin-left: 6px; color: var(--ui-muted) }
tbody th { font-weight: 500; background: var(--ui-toolbar) }
.note { color: var(--ui-muted) }
.warning { background: #fff7e2; color: #794700 }
.toolbar, .pages, .info { display: flex; flex-wrap: wrap; align-items: center; gap: 5px 12px }
.toolbar select { width: auto; margin-left: auto }
.pages { gap: 5px }
.grid-row { display: grid; align-items: center; grid-template-columns: 1.15fr .55fr .7fr 1.2fr 1fr 1fr 1fr; gap: 4px }
summary { cursor: pointer; list-style: none }
summary:hover, details[open] summary { background: #e8f1ff }
summary:focus-visible { outline: 2px solid #75a8ff; outline-offset: -2px }
summary span:first-child::before { content: '▸'; margin-right: 5px; color: #1551ac }
details[open] summary span:first-child::before { content: '▾' }
summary small { display: none }
.info { padding-left: 23px; background: var(--ui-toolbar) }
@container call-window (max-width: 715px) {
  thead small { display: block; margin: 0 }
  th, td { padding: 4px 5px }
  .heading { display: none }
  summary.grid-row { grid-template-columns: 1.2fr .5fr .65fr 1fr; padding: 7px 6px }
  summary span:nth-child(6) { grid-column: span 2 }
  summary small { display: block; font-size: 11px; color: var(--ui-muted) }
  .info { padding-left: 8px }
}
</style>
