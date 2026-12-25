<script setup lang="ts">
const { can, identity } = useAccess()
const masked = !!identity.value?.numberMask
import { ExternalLink, PhoneCall } from '@lucide/vue'
import { callFragment } from '#shared/cdrLinks'
import { liveState, type LiveCall, type LiveDetail, type LivePacket } from '#shared/live'

const props = defineProps<{ row:LiveCall & { received:number }, now:number, running:boolean, online:boolean }>()
const emit = defineEmits<{ close:[], resume:[] }>()
const { t } = useUiLanguage()
const { formatTime, formatSensorTime, zoneLabel } = useTimeZone()
const info = shallowRef<LiveDetail>()
const packets = shallowRef<LivePacket[]>([])
const omitted = ref(0)
const state = computed(() => info.value?.state)
const ended = computed(() => ['ended','found','waiting','database','timeout','no-id'].includes(state.value ?? ''))
const elapsed = ref(props.row.seconds)
watchEffect(() => {
  if (!ended.value && props.online && props.running && state.value !== 'unavailable' && state.value !== 'unknown')
    elapsed.value = props.row.seconds + Math.max(0,Math.floor((props.now - props.row.received) / 1000))
})
const messages = {
  ended:'Вызов завершён.',
  disabled:'Сбор SIP отключён на сенсоре.',
  unavailable:'Данные вызова временно недоступны. Показаны последние сведения.',
  unknown:'Сведения об этом вызове больше недоступны. Проверьте журнал CDR.',
  waiting:'Ожидаем запись в CDR…',
  timeout:'Запись не найдена за две минуты. Проверьте журнал CDR позже.',
  database:'Не удалось проверить CDR. Повторяем запрос…',
  'no-id':'Нет Call-ID для поиска в CDR.',
  active:'', found:'',
}
const note = computed(() => !props.running ? 'Пауза' : !props.online ? 'Переподключение' :
  state.value ? messages[state.value] : 'Загрузка…')
useLiveChannel(`calls.info:${props.row.id}`,toRef(props,'running'), update => {
  if (update?.state === 'unknown' && identity.value?.restricted) {
    emit('close')
    return
  }
  info.value = update ?? undefined
  if (update?.packets) {
    packets.value = update.packets
    omitted.value = update.omitted ?? 0
  }
})
function stamp(us:number) {
  return formatTime(Math.floor(us/1000)) + '.' + String(us%1000000).padStart(6,'0').slice(0,3)
}
</script>

<template>
  <Dialog visible modal class="compact-ui vm-dialog live-details" :style="{width:'860px'}"
          :pt="{mask:{class:'vm-mask'}}" :draggable="false" aria-labelledby="live-title"
          :close-button-props="{ 'aria-label':t('Закрыть'), severity:'secondary', text:true }"
          @update:visible="emit('close')">
    <template #header>
      <h2 class="p-dialog-title" id="live-title"><PhoneCall :size="15" />{{ t('Детали активного звонка') }}</h2>
    </template>
    <div class="detail">
      <div class="summary">
        <strong>{{ row.caller || '—' }} → {{ row.called || '—' }}</strong>
        <span :class="sipClass(row.code)">{{ row.code ?? '—' }} · {{ t(ended ? 'Завершён' : liveState(row)) }}</span>
        <time>{{ duration(info?.candidates?.length === 1 ? info.candidates[0]?.duration : elapsed) }}</time>
      </div>
      <dl>
        <div><dt>{{ t('Начало') }}</dt><dd>{{ formatTime(row.started,true) }} {{ zoneLabel }}</dd></div>
        <div><dt>{{ t('Сенсор') }}</dt><dd>{{ row.sensorId ? '#'+row.sensorId : '—' }} · {{ row.sensor }}</dd></div>
        <div><dt>IP A</dt><dd><HostAddress :address="row.source" /></dd></div>
        <div><dt>IP B</dt><dd><HostAddress :address="row.destination" /></dd></div>
        <div v-if="row.proxies.length" class="wide"><dt>{{ t('Прокси') }}</dt><dd>{{ row.proxies.join(', ') }}</dd></div>
        <div v-if="!masked" class="wide"><dt>Call-ID</dt><dd>{{ row.callId || '—' }}</dd></div>
      </dl>
      <LiveAudio v-if="!masked && can('listen') && row.connected && running && online && state === 'active' && info?.audio && info.audio !== 'ended'"
                 :id="row.id" :codec="info.audio" />
      <div v-if="note" class="notice" role="status">
        {{ t(note) }}
        <button v-if="!running" class="action" @click="emit('resume')">{{ t('Возобновить') }}</button>
      </div>
      <div v-if="info?.candidates?.length" class="results">
        <p v-if="info.candidates.length > 1">{{ t('Найдено несколько CDR. Сверьте стороны и время вызова.') }}</p>
        <RelatedCdrLink v-for="cdr of info.candidates" :key="callFragment(cdr)" :row="cdr" class="candidate">
          <strong v-if="can('details')">{{ t('Открыть CDR') }} #{{ cdr.ID }} <ExternalLink :size="12" /></strong>
          <strong v-else>CDR #{{ cdr.ID }}</strong>
          <time>{{ formatSensorTime(cdr.calldate,true) }}</time>
          <span>{{ cdr.caller || '—' }} → {{ cdr.called || '—' }}</span>
          <span :class="sipClass(cdr.lastSIPresponseNum)">{{ cdr.lastSIPresponseNum ?? '—' }}</span>
          <span>{{ duration(cdr.duration) }}</span>
        </RelatedCdrLink>
        <p v-if="info.more">{{ t('Показаны первые 20 совпадений.') }}</p>
      </div>
      <div v-if="masked" class="notice">{{ t('При маскировании доступны только технические данные SIP. Прослушивание отключено.') }}</div>
      <div class="bar"><strong>{{ t('Пакеты SIP') }} · {{ packets.length }}</strong>
        <span v-if="omitted">{{ t('Пропущено') }} · {{ omitted }}</span>
        <span>{{ zoneLabel }}</span>
      </div>
      <div class="packets" v-if="packets.length">
        <div class="line labels">
          <span>{{ t('Время') }}</span><span>{{ t('Источник') }}</span><span>{{ t('Назначение') }}</span>
          <span>SIP</span><span>CSeq</span><span>{{ t('Байт') }}</span>
        </div>
        <div class="line packet" v-for="(packet,i) in packets" :key="i">
          <time>{{ stamp(packet.time) }}</time>
          <span class="src">{{ packet.from }}</span><span class="dst">{{ packet.to }}</span>
          <strong :class="sipClass(packet.code)">{{ packet.code ?? packet.method }}</strong>
          <span class="seq">{{ packet.cseq ?? '—' }}</span><span class="bytes" :data-label="t('Байт')">{{ packet.bytes || '—' }}</span>
        </div>
      </div>
      <p v-else-if="state === 'active'" class="notice">{{ t('Сенсор пока не передал пакеты SIP.') }}</p>
    </div>
  </Dialog>
</template>

<style scoped>
.detail { font-size:12px; font-variant-numeric:tabular-nums; color:var(--ui-label); overflow-wrap:anywhere }
h2,.summary,.notice,.bar,.candidate { display:flex; flex-wrap:wrap; gap:6px 12px; align-items:center }
.summary,.notice,.bar,.candidate,.results p { padding:6px 10px; border-bottom:1px solid var(--ui-line) }
.summary strong { font-size:14px; color:#17243b }
.summary time,.bar span:last-child { margin-left:auto }
.notice,.bar { background:var(--ui-toolbar); color:var(--ui-muted) }
.results { max-height:22dvh; overflow:auto }
.results a strong { color:#1551ac }
.results svg { display:inline }
.results a:hover,.results a:focus-visible { background:#e9f2ff }
dl { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)) }
dl div { display:grid; grid-template-columns:95px minmax(0,1fr); border-bottom:1px solid var(--ui-line) }
dt,dd { padding:4px 9px }
dt { background:#f6f9fc; color:var(--ui-muted) }
.wide { grid-column:1/-1 }
dd,.packet { user-select:text }
.packets { max-height:44dvh; overflow:auto }
.line { display:grid; grid-template-columns:110px 1fr 1fr 105px 88px 47px; gap:4px 8px; padding:4px 10px; border-bottom:1px solid var(--ui-line) }
.labels { position:sticky; top:0; background:var(--ui-heading); font-weight:600 }
@media(max-width:780px) {
  dl { grid-template-columns:1fr }
  .labels { display:none }
  .packet { grid-template-columns:1fr auto; padding-block:6px }
  .src,.dst { grid-column:1/-1 }
  .dst::before { content:'→ ' }
  .packet strong { grid-area:1/2; text-align:right }
  .seq::before { content:'CSeq · ' }
  .bytes::before { content:attr(data-label) ' · ' }
  .bytes,.seq { color:var(--ui-muted) }
}
</style>
