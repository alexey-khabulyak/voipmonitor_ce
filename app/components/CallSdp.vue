<script setup lang="ts">
import { ChevronLeft, ChevronRight, ExternalLink } from '@lucide/vue'
import { exchanges, commonFormats, compareStream, type Description, type Media, type Exchange } from '#shared/sdp'
import type { SipMessage } from '#shared/sipFlow'
import { directions } from '#shared/rtp'

const props = defineProps<{ id: string, date: string, messages: SipMessage[] }>()
const emit = defineEmits<{ packet: [index: number] }>()
const { t, decimal } = useUiLanguage()
const { formatTime, zoneLabel } = useTimeZone()
const history = exchanges(props.messages)
const final = history.findLastIndex(e => e.offer && e.answer && e.code != null && e.code >= 200 && e.code < 300)
const selected = ref(final >= 0 ? final : history.length - 1)
const current = computed(() => history[selected.value])
const mediaIndex = ref(0)
const sections = computed(() => {
  const { offer, answer } = current.value ?? {}
  return Array.from({ length: Math.max(offer?.media.length ?? 0, answer?.media.length ?? 0) },
    (_, i) => offer?.media[i] ?? answer!.media[i]!)
})
watch(selected, () => { mediaIndex.value = 0 })
const pair = computed(() => [current.value?.offer, current.value?.answer])
const offer = computed(() => current.value?.offer?.media[mediaIndex.value])
const answer = computed(() => current.value?.answer?.media[mediaIndex.value])
const previous = computed(() => history.slice(0, selected.value).reverse().find(e =>
  e.dialog === current.value?.dialog && e.offer && e.answer && !e.offer.message.truncated && !e.answer.message.truncated))
const complete = computed(() => !!offer.value && !!answer.value && pair.value.every(d => d && !d.message.truncated)
  && offer.value.port !== null && answer.value.port !== null && offer.value.type === answer.value.type
  && offer.value.protocol === answer.value.protocol)
const common = computed(() => offer.value && answer.value ? commonFormats(offer.value, answer.value) : [])
const disabled = computed(() => pair.value.some(d => d?.media[mediaIndex.value]?.port === 0))

function caption(row: Exchange) {
  const message = row.answer?.message ?? row.offer!.message
  const method = row.reinvite ? 're-INVITE' : row.method
  return [formatTime(message.time / 1000), method, 'CSeq ' + (row.cseq ?? '—'), row.code].filter(Boolean).join(' · ')
}
const fields = [
  { title: t('Адрес'), read: (m: Media) => m.address },
  { title: t('Порт'), read: (m: Media) => m.port?.toString() },
  { title: t('Профиль'), read: (m: Media) => m.protocol },
  { title: t('Режим'), read: (m: Media) => m.mode },
  { title: 'ptime, ' + t('мс'), read: (m: Media) => m.ptime.replace('.', decimal.value) },
  { title: t('Форматы и PT'), read: (m: Media) => m.formats.map(f => (f.value || '?') + ' [' + f.pt + ']').join(' · ') },
]
function column(desc?: Description) {
  const media = desc?.media[mediaIndex.value]
  const before = previous.value
  const old = before && desc?.side ? [before.offer, before.answer].find(d => d?.side === desc.side)?.media[mediaIndex.value] : undefined
  return fields.map(field => {
    const value = media && field.read(media) || '—'
    const prior = old && field.read(old) || '—'
    return { value, from: media && old && value !== prior ? prior : '' }
  })
}
const cells = computed(() => pair.value.map(column))
const { data, status, execute, clear } = useFetch(`/api/calls/${props.id}/rtp`, {
  key: 'sdp-rtp-' + props.id + '-' + props.date, query: { date: props.date }, retry: 0,
  immediate: history.some(h => [h.offer, h.answer].some(d => d?.media.some(m => m.type === 'audio'))),
})
onBeforeUnmount(() => clear())
const streams = computed(() => (data.value ?? []).map(stream => {
  const comparison = current.value && compareStream(current.value, mediaIndex.value, stream)
  const { address, port, codec } = comparison ?? {}
  const differences = [address === false && 'IP', port === false && t('Порт'), codec === false && t('Кодек')].filter(Boolean)
  const result = differences.length ? t('Отличается') + ' · ' + differences.join(', ')
    : address && port ? (codec ? t('Совпадает') : t('Адрес и порт совпадают')) : t('Нет сравнения')
  return { stream, result, address, port, codec, mismatch: !!differences.length }
}))
const mismatch = computed(() => streams.value.some(s => s.address === false || s.port === false))
</script>

<template>
  <section class="sdp" :aria-label="t('Согласование SDP')">
    <p v-if="!current" role="status">{{ t('В захвате нет доступных сообщений SDP.') }}</p>
    <template v-else>
      <div class="history">
        <strong>{{ t('История') }} · {{ zoneLabel }}</strong>
        <select v-model="selected" class="control" :aria-label="t('История SDP')">
          <option v-for="(row, i) in history" :key="i" :value="i">{{ caption(row) }}</option>
        </select>
        <div class="steps">
          <button class="action" :disabled="!selected" :aria-label="t('Назад')" @click="selected--"><ChevronLeft :size="15" /></button>
          <span>{{ selected + 1 }} {{ t('из') }} {{ history.length }}</span>
          <button class="action" :disabled="selected === history.length - 1" :aria-label="t('Далее')" @click="selected++"><ChevronRight :size="15" /></button>
        </div>
      </div>
      <div v-if="sections.length" class="media">
        <button v-for="m in sections" :key="m.index" :aria-pressed="mediaIndex === m.index" @click="mediaIndex = m.index">
          {{ m.index + 1 }} · {{ m.type || '—' }}
        </button>
        <span v-if="previous && cells.some(group => group.some(cell => cell.from))" class="redirect">
          {{ t('Изменения относительно') }} {{ caption(previous) }}
        </span>
      </div>
      <table :aria-label="t('Параметры SDP')">
        <thead>
          <tr><th>{{ t('Параметр') }}</th>
            <th v-for="(desc, i) in pair" :key="i" scope="col">
              {{ i ? t('Ответ') : t('Предложение') }}{{ desc?.side ? ' · ' + desc.side : '' }}
              <button v-if="desc" class="packet-link" :title="t('Открыть пакет в обмене SIP')" @click="emit('packet', desc.packet)">
                #{{ desc.packet + 1 }} {{ desc.message.code ?? desc.message.method }} <ExternalLink :size="12" />
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(field, i) in fields" :key="field.title">
            <th scope="row">{{ field.title }}</th>
            <td v-for="(group, j) in cells" :key="j" :class="{ changed: group[i]!.from }">
              <del v-if="group[i]!.from">{{ group[i]!.from }}</del> {{ group[i]!.value }}
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="current.code && current.code >= 300" class="warning">{{ t('Запрос отклонён') }} · SIP {{ current.code }}</p>
      <p v-else-if="!complete" class="warning">{{ t('Не хватает данных предложения или ответа. Сравнение ограничено.') }}</p>
      <p v-else-if="disabled">{{ t('Порт 0 · медиапоток отключён.') }}</p>
      <p v-else-if="!common.length && offer?.formats.length && answer?.formats.length &&
                    offer.formats.every(f => f.value) && answer.formats.every(f => f.value)" class="warning">
        {{ t('Нет общих форматов в предложении и ответе.') }}
      </p>
      <p v-else><strong>{{ t('Общие форматы') }}</strong> · {{ common.join(' · ') || t('Не определены') }}</p>
      <template v-if="sections[mediaIndex]?.type === 'audio'">
        <div class="rtp-title"><strong>{{ t('Потоки RTP') }}</strong> · {{ t('За весь звонок, включая другие этапы согласования.') }}</div>
        <p v-if="status === 'error'" role="alert">{{ t('Не удалось загрузить RTP.') }} <button class="action" @click="execute()">{{ t('Повторить') }}</button></p>
        <p v-else-if="!data" role="status">{{ t('Загрузка потоков…') }}</p>
        <p v-else-if="!streams.length">{{ t('Нет сохранённых потоков с принятыми пакетами.') }}</p>
        <div v-for="({ stream, address, port, codec, mismatch: differs, result }, i) in streams" :key="i" class="stream">
          <b>{{ stream.direction === 4 ? directions.rtpA : stream.direction === 8 ? directions.rtpB : '—' }}</b>
          <span>{{ stream.source ?? '—' }}:{{ stream.sport ?? '—' }} → <span :class="{ failed: address === false }">{{ stream.destination ?? '—' }}</span>:<span :class="{ failed: port === false }">{{ stream.dport ?? '—' }}</span></span>
          <span :class="{ failed: codec === false }">{{ codecName(stream.payload) }}</span>
          <strong :class="differs ? 'redirect' : address && port ? 'answered' : ''">{{ result }}</strong>
        </div>
        <p v-if="mismatch" class="warning">{{ t('Адрес назначения RTP отличается от SDP. Проверьте NAT, ICE, медиапрокси и изменения при re-INVITE.') }}</p>
        <p class="note">{{ t('Сравниваем назначение RTP с адресом приёма в SDP и кодек сенсора с общими форматами. Для отключённых направлений сравнение пропускается.') }}</p>
      </template>
    </template>
  </section>
</template>

<style scoped>
.sdp { overflow-wrap: anywhere; min-width: 0 }
.history, .steps, .media, .packet-link { display: flex; align-items: center; gap: 7px }
.history, .media { flex-wrap: wrap; padding: 4px 9px; border-bottom: 1px solid var(--ui-line) }
.history, .note, tbody th { background: var(--ui-toolbar) }
.history select { min-width: 0; max-width: 100%; flex: 1 1 250px; text-overflow: ellipsis }
.steps { margin-left: auto }
.steps button { padding: 0 5px }
.media { gap: 5px; padding-block: 3px }
.media button { padding: 3px 7px; border: 1px solid transparent; border-radius: 3px }
.media button[aria-pressed=true] { border-color: #b6c8de; background: #e8f1ff; color: #1551ac; font-weight: 600 }
.packet-link { display: inline-flex; gap: 3px; margin-left: 6px; color: #1551ac; font-weight: 500 }
.packet-link:hover { text-decoration: underline }
table { table-layout: fixed; border-collapse: collapse; white-space: normal; font-size: inherit }
th, td, .rtp-title, .stream, p { padding: 4px 9px; border-bottom: 1px solid var(--ui-line); line-height: 1.4 }
th, td { vertical-align: top; border-right: 1px solid var(--ui-line) }
th { font-size: 12px }
th:first-child { width: 20% }
thead th, .rtp-title { background: var(--ui-heading); font-weight: 600 }
.rtp-title { font-weight: 400 }
tbody th, .note { color: var(--ui-muted); font-weight: 500 }
.changed, .warning { background: #fff7e2; color: #794700 }
del { color: var(--ui-muted); margin-right: 5px }
.stream { display: grid; grid-template-columns: 58px minmax(0, 1fr) 16% 26%; align-items: center; gap: 6px }
@container call-window (max-width: 570px) {
  .history select { flex-basis: 100%; order: 2 }
  .packet-link { display: flex; margin: 0; min-height: 26px }
  th:first-child { width: 25% }
  th, td { padding: 4px }
  .stream { grid-template-columns: 48px minmax(0, 1fr) }
  .steps button, .media button { min-height: 30px }
}
</style>
