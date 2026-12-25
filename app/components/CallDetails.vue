<script setup lang="ts">
import { canViewFax } from '#shared/access'
const { can, identity } = useAccess()
const masked = !!identity.value?.numberMask
import { FileText, Ticket, Maximize2, StickyNote, Minimize2, PhoneCall, RotateCcw, X } from '@lucide/vue'
import { resizeEdges } from '~/utils/callWindow'
import { callFragment } from '#shared/cdrLinks'
import type { CallRecord } from '~/utils/cdr'

const { t, locale, decimal } = useUiLanguage()
const props = defineProps<{ pending?:boolean, call: CallRecord, viewHash: string, noted: boolean, ticketed: boolean, callerLabel?:string, calledLabel?:string }>()
const emit = defineEmits<{ tickets: [key: string, present: boolean], notes: [key: string, present: boolean] }>()
const notesOpened = ref(false)
const sharing = ref(false)
const childEditing = provideCallEditors()
const { formatSensorTime, zoneLabel } = useTimeZone()
const visible = defineModel<boolean>('visible', { required: true })
const tab = ref<'overview' | 'flow' | 'sdp' | 'rtcp' | 'quality' | 'legs' | 'history' | 'notes' | 'report' | 'tickets' | 'map'>('overview')
const flow = computed(() => tab.value !== 'overview')
const { windowStyle, full, custom, reset, startDrag, onDrag, finishDrag, onGripKey } = useCallWindow(visible, flow)
const toggleLabel = computed(() => full.value ? t('Восстановить размер') : t('Развернуть на весь экран'))
const { data: info, status, execute, clear } = useFetch(() => `/api/calls/${props.call.ID}/overview`, {
  query: computed(() => ({ date: props.call.calldate })), retry: 0, watch: false, immediate: false,
})
watch([visible, () => props.call.ID, () => props.call.calldate], ([open],previous) => {
  const keepTab=open && previous?.[0] && tab.value!=='tickets' && tab.value!=='report' &&
    (tab.value!=='history' || !!(props.call.caller || props.call.called))
  notesOpened.value = !!keepTab && tab.value==='notes'
  sharing.value = false
  if(!keepTab) tab.value = open && can('tickets') && window.history.state?.ticketReturn?.context === callFragment(props.call) ? 'tickets'
    : open && (props.call.caller || props.call.called) && window.history.state?.cdrHistory?.key === callFragment(props.call) ? 'history' : 'overview'
  clear()
  if (open) void execute()
}, { immediate: true })
onBeforeUnmount(() => clear())

const response = computed(() => {
  const { lastSIPresponseNum: code, sipText } = props.call
  // The sensor stores 0 for a call that received no SIP response.
  if (!code) return sipText || '—'
  return sipText && !sipText.startsWith(String(code)) ? code + ' ' + sipText : sipText || String(code)
})
type Stream = NonNullable<NonNullable<typeof info.value>['a']>
function jitter(value: number | null) {
  return value == null ? '—' : (value / 10).toLocaleString(locale.value)
}
const mediaRows = computed(() => [
  [t('Кодек · ptime'), (s: Stream) => codecName(s.payload) + (s.ptime == null ? '' : ' · ' + s.ptime + ' ' + t('мс'))],
  [t('Принято / потери'), (s: Stream) => (s.received ?? '—') + ' / ' + (s.lost ?? '—')],
  [t('Джиттер ср. / макс., мс'), (s: Stream) => jitter(s.jitter) + ' / ' + jitter(s.peak)],
] as const)
</script>

<template>
  <Dialog v-model:visible="visible" :close-on-escape="!sharing && !childEditing" modal class="compact-ui vm-dialog call-details"
          :pt="{ mask: { class: 'vm-mask' } }" :style="windowStyle" :draggable="false"
          :class="{ 'flow-sized': (tab === 'flow' || tab === 'sdp' || tab === 'legs') && (custom || full) }"
          aria-labelledby="call-title" :close-button-props="{ 'aria-label': t('Закрыть'), severity: 'secondary', text: true }">
    <template #header>
      <div class="call-heading" :class="{ movable: !full }"
           @pointerdown="startDrag($event, 'move')" @pointermove="onDrag" @lostpointercapture="finishDrag"
           @dblclick="full = !full">
        <h2 id="call-title" class="p-dialog-title"><PhoneCall :size="15" />{{ t('Детали звонка') }}</h2>
        <div class="identifiers"><span>CDR #{{ call.ID }}</span><span v-if="call.id_sensor != null">{{ t('Сенсор #') }}{{ call.id_sensor }}</span><span v-else>{{ t('Сенсор') }} —</span></div>
      </div>
      <CdrCopyLink :hash="callFragment(call)" :label="t('Копировать ссылку на звонок')" />
      <button type="button" class="window-toggle" :title="toggleLabel" :aria-label="toggleLabel" @click="full = !full">
        <Minimize2 v-if="full" :size="15" /><Maximize2 v-else :size="15" />
      </button>
      <template v-if="!full">
        <span v-for="edge in resizeEdges" :key="edge" class="resize" :class="'resize-' + edge"
              :style="{ cursor: edge + '-resize' }" :tabindex="edge === 'se' ? 0 : undefined"
              :role="edge === 'se' ? 'button' : undefined" :aria-hidden="edge === 'se' ? undefined : true"
              :aria-label="edge === 'se' ? t('Изменить размер окна · перетащите угол или используйте стрелки') : undefined"
              :title="edge === 'se' ? t('Изменить размер окна · перетащите угол или используйте стрелки') : undefined"
              @pointerdown="startDrag($event, edge)" @pointermove="onDrag" @lostpointercapture="finishDrag"
              @keydown="onGripKey" />
      </template>
    </template>
    <template #closeicon><X :size="16" /></template>

    <div v-if="pending" class="loading-call" role="status">{{ t('Загрузка звонка…') }}</div>
    <nav v-if="tab !== 'report' && tab !== 'tickets'" class="tabs" :class="{ masked }" :aria-label="t('Разделы звонка')">
      <button :aria-pressed="!flow" @click="tab = 'overview'">{{ t('Обзор') }}</button>
      <button v-if="can('sip')" :aria-pressed="tab === 'flow'" @click="tab = 'flow'">{{ t('Обмен SIP') }}</button>
      <button v-if="can('sip')" :aria-pressed="tab === 'sdp'" @click="tab = 'sdp'">SDP</button>
      <button :aria-pressed="tab === 'rtcp'" @click="tab = 'rtcp'">RTCP</button>
      <button :aria-pressed="tab === 'legs'" @click="tab = 'legs'">{{ t('Плечи') }}</button>
      <button :aria-pressed="tab === 'quality'" @click="tab = 'quality'">{{ t('Качество') }}</button>
      <button :aria-pressed="tab === 'map'" @click="tab = 'map'">{{ t('Карта') }}</button>
      <button v-if="call.caller || call.called" :aria-pressed="tab === 'history'" @click="tab = 'history'">{{ t('История') }}</button>
      <button v-if="!masked" class="notes-tab" :aria-pressed="tab === 'notes'" @click="notesOpened = true; tab = 'notes'">
        <StickyNote v-if="noted" :size="13" color="#ac6107" />{{ t('Заметки') }}
      </button>
      <button v-if="custom" class="reset" :title="t('Сбросить размер окна')" :aria-label="t('Сбросить размер окна')" @click="reset">
        <RotateCcw :size="13" /><span>{{ t('Сбросить размер') }}</span>
      </button>
    </nav>
    <LazyCallNotes v-if="visible && notesOpened" v-show="tab === 'notes'" :key="call.ID + call.calldate"
                   :call="call" @notes="(key, present) => emit('notes', key, present)" />
    <LazyNativeTickets v-if="visible && tab==='tickets'" :key="call.ID + call.calldate" :call="call"
                       @back="tab='overview'" @tickets="(key,present)=>emit('tickets',key,present)" />
    <LazyCallReport v-else-if="visible && tab === 'report'" :key="call.ID + call.calldate" :call="call" @back="tab = 'overview'" />
    <LazyCallHistory v-else-if="visible && tab === 'history'" :key="call.ID + call.calldate" :call="call" :view-hash="viewHash" />
    <KeepAlive v-if="visible" :key="call.ID + call.calldate">
      <LazyCallMap v-if="tab === 'map'" :id="call.ID" :date="call.calldate" />
      <LazyCallQuality v-else-if="tab === 'quality'" :id="call.ID" :date="call.calldate"
                       :duration="call.duration" :answer="info?.timing.answer" :estimated="info?.timing.estimated" />
      <LazyCallLegs v-else-if="tab === 'legs'" :call="call" :view-hash="viewHash" />
      <LazyCallRtcp v-else-if="tab === 'rtcp'" :id="call.ID" :date="call.calldate" />
      <LazyCallSipFlow v-else-if="tab === 'flow' || tab === 'sdp'" :id="call.ID" :date="call.calldate"
                       :sdp="tab === 'sdp'" @packet="tab = 'flow'" />
    </KeepAlive>
    <div v-show="!flow">
      <dl class="call-stats">
        <div><dt>{{ t('Начало,') }} {{ zoneLabel }}</dt><dd>{{ formatSensorTime(call.calldate, true).replace(',', '') }}</dd></div>
        <div><dt>{{ t('Длительность') }}</dt><dd>{{ duration(call.duration) }}</dd></div>
        <div><dt>{{ t('Разговор') }}</dt><dd>{{ duration(call.connect_duration) }}</dd></div>
        <div><dt>{{ t('Ответ SIP') }}</dt><dd :class="sipClass(call.lastSIPresponseNum)">{{ response }}</dd></div>
      </dl>

      <CallOverview v-if="info" :info="info" :call="call" />
      <div v-else-if="status === 'error'" class="overview-status" role="status">
        {{ t('Обзор недоступен.') }} <button class="action" @click="execute()">{{ t('Повторить запрос обзора') }}</button>
      </div>
      <div v-else-if="visible" class="overview-status" role="status">{{ t('Загрузка обзора…') }}</div>
      <div v-if="call.callId" class="call-id"><span>Call-ID</span>{{ call.callId }}</div>
      <table class="parties" :aria-label="t('Стороны звонка')">
        <thead>
          <tr><th scope="col">{{ t('Параметр') }}</th><th scope="col">{{ t('Откуда · A') }}</th><th scope="col">{{ t('Куда · B') }}</th></tr>
        </thead>
        <tbody>
          <tr><th scope="row">{{ t('Номер') }}</th><td>{{ call.caller || '—' }}</td><td>{{ call.called || '—' }}</td></tr>
          <tr v-if="callerLabel || calledLabel"><th scope="row">{{ t('По префиксу') }}</th><td>{{ callerLabel || '—' }}</td><td>{{ calledLabel || '—' }}</td></tr>
          <tr v-if="call.callerName"><th scope="row">{{ t('Имя') }}</th><td>{{ call.callerName }}</td><td>—</td></tr>
          <tr v-if="call.callerDomain || call.calledDomain"><th scope="row">{{ t('Домен') }}</th><td>{{ call.callerDomain || '—' }}</td><td>{{ call.calledDomain || '—' }}</td></tr>
          <tr><th scope="row">SIP IP</th>
            <td><HostAddress :address="call.source" :port="call.sourcePort" :resolved="call.sourceLabel" /></td>
            <td><HostAddress :address="call.destination" :port="call.destinationPort" :resolved="call.destinationLabel" /></td>
          </tr>
          <tr v-if="call.sourcePort || call.destinationPort"><th scope="row">{{ t('Порт') }}</th><td>{{ call.sourcePort || '—' }}</td><td>{{ call.destinationPort || '—' }}</td></tr>
          <tr v-if="call.uaA || call.uaB"><th scope="row">User-Agent</th><td>{{ call.uaA || '—' }}</td><td>{{ call.uaB || '—' }}</td></tr>
          <template v-if="info?.a || info?.b">
            <tr><th scope="row">{{ t('RTP IP и порт') }}</th>
              <td><HostAddress v-if="info.a" :address="info.a.ip" :port="info.a.port" :show-port="info.a.port != null" /><template v-else>—</template></td>
              <td><HostAddress v-if="info.b" :address="info.b.ip" :port="info.b.port" :show-port="info.b.port != null" /><template v-else>—</template></td>
            </tr>
            <tr v-for="[title, format] in mediaRows" :key="title">
              <th scope="row">{{ title }}</th>
              <td>{{ info.a ? format(info.a) : '—' }}</td>
              <td>{{ info.b ? format(info.b) : '—' }}</td>
            </tr>
          </template>
          <tr v-else-if="info"><th scope="row">{{ t('Кодек CDR') }}</th><td colspan="2">{{ codecName(call.payload) }}</td></tr>
          <tr><th scope="row">{{ t('MOS мин.') }}</th><td>{{ mos(call.a_mos_min_mult10, decimal) }}</td><td>{{ mos(call.b_mos_min_mult10, decimal) }}</td></tr>
        </tbody>
      </table>

      <CallDtmf v-if="visible && !flow && can('dtmf')" :key="'dtmf-' + call.ID + call.calldate" :id="call.ID" :date="call.calldate" />
      <CallExtra v-if="visible" :key="'extra-' + call.ID + call.calldate" :id="call.ID" :date="call.calldate" />
      <CallRtp v-if="visible" :key="call.ID + call.calldate" :id="call.ID" :date="call.calldate" />
      <!-- Stays mounted on the other tabs: a recording keeps playing and a download keeps running while the call is examined. -->
      <div v-if="visible && (!masked || can('tickets') || can('export'))" class="media-tools" role="group" :aria-label="t('Действия с записью CDR')">
        <CallAudio v-if="can('play') || can('wav')" :key="'wav-' + call.ID + call.calldate" :id="call.ID" :date="call.calldate" />
        <CallFax v-if="identity && canViewFax(identity) && call.payload === 1000" :key="'fax-' + call.ID + call.calldate" :id="call.ID" :date="call.calldate" />
        <CallPcap v-if="can('pcap')" :key="'pcap-' + call.ID" :id="call.ID" :date="call.calldate" />
        <LazyCallShare v-model:visible="sharing" v-if="((can('share') && can('sip')) || identity?.nativeActions?.privateShare) && can('calls') && can('details') && !masked" :key="call.ID + call.calldate" :call="call" />
        <button v-if="can('tickets')" class="action" :class="{ linked: ticketed }" @click="tab = 'tickets'"><Ticket :size="14" />{{ t('Обращения') }}</button>
        <button v-if="can('export')" class="action" @click="tab = 'report'"><FileText :size="14" />{{ t('Создать отчёт') }}</button>
      </div>
    </div>
  </Dialog>
</template>

<style scoped>
.loading-call { position:absolute; inset:44px 0 0; z-index:20; display:grid; place-items:center; background:var(--ui-panel,#fff); }
:global(.p-dialog.call-details) { position: relative; container: call-window / inline-size }
:global(.call-details .p-dialog-header) { position: static }
:global(.call-details.flow-sized .p-dialog-content) { display: flex; flex-direction: column; flex: 1; min-height: 0 }
.movable { cursor: move; touch-action: none; user-select: none }
.window-toggle { display: grid; place-items: center; flex: none; width: 27px; height: 27px; border-radius: 4px; color: var(--ui-label) }
.window-toggle:hover { background: #e2ebf6 }
.resize { position: absolute; z-index: 4; touch-action: none; user-select: none }
.resize-n, .resize-s { height: 5px; inset-inline: 12px }
.resize-e, .resize-w { width: 5px; inset-block: 12px }
.resize-nw, .resize-ne, .resize-sw, .resize-se { width: 12px; height: 12px }
.resize-n, .resize-nw, .resize-ne { top: 0 }
.resize-e, .resize-ne, .resize-se { right: 0 }
.resize-s, .resize-sw, .resize-se { bottom: 0 }
.resize-w, .resize-nw, .resize-sw { left: 0 }
.resize-se { width: 17px; height: 17px; color: #8396ad }
.resize-se::before {
  content: ''; position: absolute; inset: 3px 2px 2px 3px;
  background: repeating-linear-gradient(-45deg, transparent 0 2px, currentColor 2px 3.5px);
  clip-path: polygon(100% 0, 100% 100%, 0 100%);
}
.resize-se:hover, .resize-se:focus-visible { color: #1551ac }
.resize-se:focus-visible { outline: 2px solid currentColor; outline-offset: -2px }
.tabs .reset { margin-left: auto; display: flex; align-items: center; gap: 5px; color: var(--ui-muted) }
@container call-window (max-width: 760px) { .reset span { display: none } }
.notes-tab { display: inline-flex; gap: 4px; align-items: center }
@media (max-width: 690px) { .window-toggle { width: 30px; height: 34px } }
.tabs { display: flex; flex-wrap: wrap; padding: 0 5px; background: var(--ui-toolbar); border-bottom: 1px solid var(--ui-line); position: sticky; top: 0; z-index: 2 }
.tabs button { height: 29px; padding: 0 12px; color: var(--ui-label); border-bottom: 2px solid transparent; font-size: 12px }
.tabs button:hover { background: #e7f1ff }
.tabs button[aria-pressed=true] { border-color: #2161bf; font-weight: 600; color: #1551ac }
.tabs button:focus-visible { outline-offset: -2px }
@container call-window (max-width: 730px) { .tabs button { padding-inline: 7px } }
@media (max-width: 690px) { .tabs button { height: 34px } }
.call-heading, h2, .identifiers, .media-tools { display: flex; align-items: center }
.call-heading { flex: 1; flex-wrap: wrap; gap: 2px 14px; min-width: 0 }
h2 { gap: 7px }
h2 svg { color: #215cd9 }
.identifiers { flex-wrap: wrap; gap: 2px 12px; color: var(--ui-muted); font-size: 12px; overflow-wrap: anywhere }
.call-stats { display: grid; grid-template-columns: 1.45fr 1fr 1fr 1.3fr }
.call-stats div { overflow-wrap: anywhere; min-width: 0; padding: 6px 10px; border-right: 1px solid var(--ui-line) }
.call-stats div:last-child { border-right: 0 }
dt { font-size: 12px; color: var(--ui-muted) }
dd { font-weight: 600; margin-top: 2px }
.overview-status { padding: 5px 10px; font-size: 12px; color: var(--ui-muted); border-top: 1px solid var(--ui-line) }
.call-id { padding: 4px 10px; display: flex; gap: 10px; border-top: 1px solid var(--ui-line); overflow-wrap: anywhere; user-select: all }
.call-id span { flex: none; color: var(--ui-muted); user-select: none }
.parties { table-layout: fixed; border-collapse: collapse; font-size: inherit; white-space: normal }
.parties th, .parties td {
  padding: 3px 10px;
  height: 24px;
  border: 1px solid var(--ui-line);
  overflow-wrap: anywhere;
}
.parties tr > :first-child { width: 23%; border-left: 0 }
.parties tr > :last-child { border-right: 0 }
.parties th { background: var(--ui-heading); color: var(--ui-label); font-size: 12px }
.parties tbody th { background: var(--ui-toolbar); font-weight: 500; color: var(--ui-muted) }
.parties tbody tr:first-child td { font-weight: 600 }
.media-tools { flex-wrap: wrap; gap: 6px; padding: 9px 10px; background: var(--ui-toolbar) }
.media-tools .linked { color: #06755c; background: #e6f7f1; border-color: #9acfbf }
.media-tools :deep(p) { flex-basis: 100%; order: 2; font-size: 12px; color: var(--ui-muted) }
.media-tools :deep([role=alert]) { color: #bb3447 }
.media-tools :deep(#pcap-note) { order: 3 }
@container call-window (max-width: 580px) {
  .call-heading { flex-direction: column; align-items: flex-start }
  .call-stats { grid-template-columns: 1.25fr 1fr }
  .call-stats div { padding: 5px 8px }
  .call-stats div:nth-child(even) { border-right: 0 }
  .call-stats div:nth-child(n+3) { border-top: 1px solid var(--ui-line) }
  .parties th, .parties td { padding: 5px 6px; font-size: 12px }
  .parties tr > :first-child { width: 25% }
  .media-tools { padding: 8px }
  .media-tools > :deep(button) { flex: 1 }
}
@container call-window (max-width: 525px) {
  .tabs { padding: 0 }
  .tabs button:not(.reset) { flex: 0 0 33.333%; padding-inline: 1px; justify-content: center; font-size: 11px }
  .tabs.masked button:not(.reset) { flex: 1 0 auto }
  .tabs:has(.reset) { padding-right: 26px }
  .tabs .reset { position: absolute; right: 0; top: 0; padding-inline: 6px }
}
@container call-window (max-width: 375px) {
  .tabs button { padding-inline: 4px; font-size: 11px }
  .media-tools > :deep(.primary) { flex-basis: 100% }
}
</style>
