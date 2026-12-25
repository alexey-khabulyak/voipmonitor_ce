<script setup lang="ts">
import { ChevronLeft, ChevronRight, RefreshCw } from '@lucide/vue'
import { captureLabels, filterCapture, sipColumns, type CaptureFilter, type SipFlow, type SipMessage } from '#shared/sipFlow'

const { t, decimal, language } = useUiLanguage()
const props = defineProps<{ id: string, date: string, sdp: boolean, combined?: SipFlow }>()
const emit = defineEmits<{ packet: [] }>()
const visited = ref(false)
watch(() => props.sdp, active => { if (active) visited.value = true }, { immediate: true })
async function showPacket(index: number) {
  source.value = 'all'
  emit('packet')
  await nextTick()
  choose(index, true)
}
const { formatTime, zoneLabel } = useTimeZone()
const data = shallowRef<SipFlow | undefined>(props.combined)
const pending = ref(false)
const error = ref('')
const clock = ref(false)
const selected = ref(0)
const packet = ref<HTMLElement>()
const plot = ref<HTMLElement>()
const source = ref<CaptureFilter>('all')
const filtered = computed(() => filterCapture(data.value?.messages ?? [], source.value))
const current = computed(() => filtered.value[selected.value])
const groupIps = ref(true)
const columns = computed(() => sipColumns(filtered.value,groupIps.value ? data.value?.ipGroups : undefined))
const nodes = computed(() => columns.value.nodes)
watch(source, () => {
  selected.value = 0
  packet.value?.scrollTo(0, 0)
  plot.value?.scrollTo(0, 0)
}, { flush: 'sync' })
const messages = computed(() => {
  const rows = filtered.value
  const positions = new Map(nodes.value.map((node, i) => [node.key, (i + .5) / nodes.value.length * 100]))
  return rows.map((m, i) => {
    const pair = columns.value.pairs[i]!
    const start = positions.get(pair.start)!, end = positions.get(pair.end)!
    const style = { left: Math.min(start, end) + '%', width: Math.abs(end - start) + '%' }
    return { ...m, style, reverse: start > end, elapsed: m.time - data.value!.messages[0]!.time,
      delta: i === 0 ? null : m.time - rows[i - 1]!.time }
  })
})
const controller = new AbortController()
async function load() {
  pending.value = true
  error.value = ''
  try {
    data.value = await $fetch<SipFlow>('/api/calls/' + props.id + '/sip', {
      headers: { 'x-ui-language': language.value },
      query: { date: props.date }, signal: controller.signal, retry: 0,
    })
  } catch (e) {
    const code = (e as { statusCode?: number }).statusCode
    error.value = code === 404 ? t('На сенсоре нет SIP-захвата для этого звонка.')
      : code === 413 ? t('SIP-захват превышает 8 МБ. Скачайте PCAP из обзора.')
      : code === 429 ? t('Сервер занят')
      : code === 415 || code === 422 ? t('Не удалось прочитать SIP-захват.')
      : t('Не удалось получить SIP с сенсора.')
  } finally { pending.value = false }
}
onMounted(() => { if (!props.combined) void load() })
onBeforeUnmount(() => controller.abort())
function choose(index: number, navigate = false) {
  if (!messages.value[index]) return
  selected.value = index
  packet.value?.scrollTo(0, 0)
  if (navigate) plot.value?.querySelectorAll<HTMLButtonElement>('.event')[index]?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
function timestamp(us: number, full = false) {
  return formatTime(Math.floor(us / 1000), full).replace(',', '') + decimal.value + String(us % 1000000).padStart(6, '0')
}
function seconds(us: number) {
  return (us / 1e6).toFixed(6).replace('.', decimal.value)
}
function caption(m: SipMessage) {
  return (m.leg ? m.leg + ' · ' : '') + m.label + (m.code && m.method ? ' · ' + m.method : '') + (m.sdp ? ' · SDP' : '')
}
</script>

<template>
  <section class="flow" :aria-label="t('История SIP')">
    <div v-if="pending" class="notice" role="status"><RefreshCw class="animate-spin" :size="14" />{{ t('Загрузка SIP…') }}</div>
    <div v-else-if="error" class="notice" role="alert">
      {{ error }} <button class="action" @click="load">{{ t('Повторить') }}</button>
    </div>
    <template v-else-if="data">
      <div v-if="data.partial || data.skipped || data.limited" class="notice warning" role="status">
        {{ t('Неполный захват.') }}
        <span v-if="data.skipped">{{ t('Пропущено кадров —') }} {{ data.skipped }}.</span>
        <span v-if="data.limited && combined">{{ t('Достигнут лимит сообщений одного из плеч.') }}</span>
        <span v-else-if="data.limited">{{ t('Показаны первые') }} {{ data.messages.length }} {{ t('сообщений.') }}</span>
        <span v-if="data.partial">{{ t('Есть обрезанные данные.') }}</span>
      </div>
      <LazyCallSdp v-if="visited" v-show="sdp" :id="id" :date="date" :messages="data.messages" @packet="showPacket" />
      <template v-if="!sdp">
      <div v-if="!current" class="notice" role="status">{{ t('В захвате нет доступных сообщений SIP.') }}</div>
      <div v-else class="flow-layout">
        <div class="diagram">
          <div class="toolbar">
            <strong>{{ t('Сообщения ·') }} {{ messages.length }}</strong>
            <CaptureSourceFilter v-model="source" :rows="data.messages" />
            <label v-if="data.ipGroups"><input v-model="groupIps" type="checkbox"> {{ t('Группа IP') }}</label>
            <label><input v-model="clock" type="checkbox"> {{ t('Время,') }} {{ zoneLabel }}</label>
          </div>
          <div ref="plot" class="plot">
            <div class="ladder" :class="{ pair: nodes.length === 2 }" :style="{ '--nodes': nodes.length, '--time': clock ? '120px' : '82px' }">
              <div class="head grid-row">
                <span>{{ clock ? t('Время') : t('От начала, с') }}</span>
                <span :title="t('Интервал от предыдущего сообщения в миллисекундах')">{{ t('Δ, мс') }}</span>
                <div class="nodes">
                  <span v-for="node in nodes" :key="node.key">
                    <strong v-if="node.group">{{ node.group }}</strong>
                    <HostAddress v-else :address="node.address" :resolved="data?.hostLabels?.[node.address]" stacked />
                  </span>
                </div>
              </div>
              <button v-for="(m, i) in messages" :key="i" class="event grid-row" :aria-pressed="selected === i"
                      :title="m.from + ' → ' + m.to + ' · ' + caption(m)"
                      :aria-label="(i + 1) + '. ' + caption(m) + ', ' + m.from + ' → ' + m.to" @click="choose(i)">
                <span :title="timestamp(m.time, true)">{{ clock ? timestamp(m.time) : seconds(m.elapsed) }}</span>
                <span>{{ m.delta == null ? '—' : (m.delta / 1000).toFixed(3).replace('.', decimal) }}</span>
                <span class="path" :class="sipClass(m.code) || 'signal'">
                  <i class="arrow" :style="m.style" :class="{ reverse: m.reverse, loop: m.from === m.to }">
                    <b><em v-if="m.repeated">{{ t('Повтор ·') }} </em>{{ caption(m) }}{{ m.truncated ? ' …' : '' }}</b>
                  </i>
                </span>
              </button>
            </div>
          </div>
        </div>
        <div class="inspector">
          <div class="toolbar">
            <strong>{{ t('Пакет') }} {{ selected + 1 }} / {{ messages.length }}</strong>
            <span v-if="current.cseq">CSeq {{ current.cseq }} {{ current.method }}</span>
            <div class="step">
              <button class="action" :aria-label="t('Предыдущий пакет')" :disabled="!selected" @click="choose(selected - 1, true)"><ChevronLeft :size="15" /></button>
              <button class="action" :aria-label="t('Следующий пакет')" :disabled="selected === messages.length - 1" @click="choose(selected + 1, true)"><ChevronRight :size="15" /></button>
            </div>
          </div>
          <div ref="packet" class="packet" tabindex="0" :aria-label="t('Содержимое SIP')">
            <div class="meta"><strong v-if="current.leg">CDR {{ current.leg }} · </strong>{{ timestamp(current.time, true) }} {{ zoneLabel }} · {{ current.transport }} ·
              <strong :title="t('Источник определён по заголовкам кадра. ID отправителя HEP в PCAP отсутствует.')">{{ t(captureLabels[current.captureSource ?? 'unknown']) }}</strong><br>
              <HostAddress :address="current.from" :resolved="data?.hostLabels?.[current.from]" /> → <HostAddress :address="current.to" :resolved="data?.hostLabels?.[current.to]" />
              <strong v-if="current.repeated"> {{ t('· Повтор') }}</strong>
              <strong v-if="current.truncated"> {{ t('· Обрезано') }}</strong>
            </div>
            <pre>{{ current.headers }}</pre>
            <template v-if="current.body">
              <h3>{{ current.sdp ? 'SDP' : t('Тело сообщения') }}</h3>
              <pre>{{ current.body }}</pre>
            </template>
          </div>
        </div>
      </div>
      <p v-if="current" class="note">{{ t('Источник оценён по кадру.') }} {{ t('Авторизация и DTMF скрыты. Δ — интервал от предыдущего видимого сообщения.') }}</p>
      </template>
    </template>
  </section>
</template>

<style scoped>
.flow { font-size: 12px; background: white; color: var(--ui-label); overflow-wrap: anywhere }
.notice, .toolbar, .toolbar label, .step { display: flex; align-items: center; gap: 6px }
.notice { padding: 14px; flex-wrap: wrap }
.warning { background: #fff7e2; color: #794700; padding: 5px 10px }
.flow-layout { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr); height: clamp(280px, 71dvh, 760px) }
.diagram, .inspector { display: flex; flex-direction: column; min-height: 0; min-width: 0 }
.inspector { border-left: 1px solid #b6c8de }
.toolbar { padding: 3px 8px; min-height: 35px; border-bottom: 1px solid var(--ui-line); color: var(--ui-muted); flex-wrap: wrap }
.toolbar strong { font-weight: 600; color: #24354e }
.toolbar label, .step { margin-left: auto }
.diagram .capture-source { height: 26px; font-size: 12px }
.toolbar label { cursor: pointer }
.step .action { width: 26px; height: 25px; padding: 0 }
.plot, .packet { overflow: auto; overscroll-behavior: contain; flex: 1 }
.ladder { min-width: calc(var(--time) + 71px + var(--nodes) * 144px) }
.grid-row { display: grid; width: 100%; grid-template-columns: var(--time) 71px minmax(0,1fr); align-items: stretch }
.grid-row > span:not(.path) { padding: 0 6px; align-self: center; text-align: right }
.grid-row > span:nth-child(2) { color: var(--ui-muted) }
.head { position: sticky; top: 0; z-index: 1; background: var(--ui-heading); font-weight: 600; border-bottom: 1px solid var(--ui-line) }
.nodes { display: grid; grid-template-columns: repeat(var(--nodes), minmax(0,1fr)); text-align: center }
.nodes > span { min-width: 0; border-left: 1px solid var(--ui-line); padding: 6px 2px }
.event { min-height: 32px; border-bottom: 1px solid #e6ebf0 }
.event:hover { background: #f0f6ff }
.event[aria-pressed=true] { background: #e0edff; box-shadow: inset 3px 0 #2464bf }
.event:focus-visible { outline-offset: -2px }
.signal { color: #1959be }
.path { position: relative; border-left: 1px solid var(--ui-line);
  background: linear-gradient(90deg, transparent calc(50% - .5px), #b5c3d6 calc(50% - .5px), #b5c3d6 calc(50% + .5px), transparent calc(50% + .5px)) 0 0 / calc(100% / var(--nodes)) 100% }
.arrow { position: absolute; bottom: 6px; border-bottom: 1px solid; font-style: normal }
.arrow::after { content: ''; position: absolute; bottom: -4px; right: 0; border: 4px solid transparent; border-right: 0; border-left: 7px solid }
.arrow.reverse::after { right: auto; left: 0; transform: rotate(180deg) }
.arrow.loop { width: 36% !important; transform: translateX(-50%) }
.pair .arrow b { margin-inline: -34% }
.arrow b { display: block; font-weight: 600; padding: 0 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
em { font-style: normal; color: #965409 }
.meta, h3 { background: var(--ui-heading); padding: 5px 9px; border-bottom: 1px solid var(--ui-line) }
h3 { font-weight: 600; border-top: 1px solid var(--ui-line) }
pre { margin: 0; font: 12px/1.45 Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; padding: 7px 9px; color: #20344d }
.note { padding: 5px 9px; border-top: 1px solid var(--ui-line); background: var(--ui-toolbar); color: var(--ui-muted) }
@container call-window (max-width: 860px) {
  .flow-layout { grid-template-columns: minmax(0,1fr); grid-template-rows: 1fr 1fr; height: clamp(410px, calc(100dvh - 180px), 810px) }
  .inspector { border-left: 0; border-top: 1px solid #b6c8de }
  .event { min-height: 36px }
  .step .action { height: 30px; width: 30px }
}
@container call-window (max-width: 490px) {
  .ladder { min-width: calc(min(var(--time), 98px) + var(--nodes) * 100px) }
  .grid-row { grid-template-columns: min(var(--time), 98px) minmax(0,1fr); font-size: 11px }
  .grid-row > span:not(.path) { padding: 0 4px; grid-column: 1 }
  .grid-row > span:nth-child(2) { font-size: 10px }
  .grid-row > :last-child { grid-column: 2; grid-row: 1 / 3 }
  .nodes > span { overflow-wrap: anywhere; align-content: center }
  .arrow b { text-align: center }
  .event { min-height: 39px }
  .arrow { bottom: 8px }
  .toolbar { padding: 3px 5px }
  .inspector .toolbar > span { display: none }
}
/* A manually sized dialog gives the two scrollable panes the available space. */
:global(.call-details.flow-sized .flow) { flex: 1; display: flex; flex-direction: column; min-height: 0 }
:global(.call-details.flow-sized .flow-layout) { flex: 1; height: auto; min-height: var(--flow-min-height, 170px) }
@container call-window (max-width: 860px) {
  .flow { --flow-min-height: 256px }
}
</style>
