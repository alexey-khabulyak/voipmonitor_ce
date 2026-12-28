<script setup lang="ts">
const { can, identity } = useAccess()
import { SlidersHorizontal, Download, Play, Pause, Square, ChevronRight, RefreshCw, Radio } from '@lucide/vue'
import { captureOptions, sipTypes, type CaptureFrame, type CaptureEnd, type CaptureRow } from '#shared/sniffer'
import { captureLabels, filterCapture, type CaptureFilter } from '#shared/sipFlow'

const { t } = useUiLanguage()
const masked = !!identity.value?.numberMask
const searchLabel = computed(()=>t(masked ? 'IP, порт, транспорт, метод или код SIP' : 'Поиск по сообщениям'))
const { formatTime, zoneLabel } = useTimeZone()
useHead(()=>({title:t('Захват SIP · VoIPmonitor')}))
provideIpAliases()
const { data, error, refresh, status } = useFetch('/api/capture-sensors',{retry:0,lazy:true})
const ready = computed(()=>!!data.value?.available && status.value==='success')
const sensors = computed(()=>data.value?.sensors.filter(item=>item.enabled) ?? [])
const sensor = ref<number>()
watch(sensors,list=>{
  if (!list.some(s=>s.id===sensor.value)) sensor.value = list.find(s=>s.version)?.id ?? list[0]?.id
},{immediate:true})
const connection = useState<string>('connection')
watchEffect(()=>{connection.value = status.value==='pending' ? 'Подключение' : error.value ? 'Ошибка связи'
  : sensors.value.some(s=>s.id===sensor.value && s.version) ? 'Сенсор на связи' : 'Сенсор недоступен'})
const form = reactive({ip:'',number:'',port:'',type:'',seconds:30})
const options = computed(()=>captureOptions.safeParse({ ...form, sensor:sensor.value, port:form.port ? Number(form.port) : null }))
const filterWarning = computed(()=>{
  if (masked) return !form.ip && !form.type ? 'Укажите IP или тип SIP.' : 'Проверьте IP и порт.'
  return !form.ip && !form.number && !form.type ? 'Укажите IP, номер или тип SIP.' : 'Проверьте IP, порт и номер.'
})
const states = {
  idle:'Готов к запуску', starting:'Подключение', running:'Захват идёт', stopping:'Остановка…',
  denied:'Доступ к захвату запрещён', busy:'Все сессии захвата заняты', unavailable:'Нет доступных таблиц Live Sniffer', error:'Ошибка захвата. Проверьте сенсор и БД.',
  expired:'Время истекло', stopped:'Захват остановлен', limit:'Достигнут лимит захвата',
  unconfirmed:'Остановка не подтверждена. Проверьте сенсор.', lost:'Соединение прервано. Проверьте состояние захвата.'
}
const phase = ref<keyof typeof states>('idle')
const active = computed(()=>['starting','running','stopping'].includes(phase.value))
const failed = computed(()=>['unavailable','denied','error','busy','unconfirmed','lost'].includes(phase.value))
const remaining = ref(0)
const search = ref('')
const source = ref<CaptureFilter>('all')
const paused = ref(false)
const rows = shallowRef<CaptureRow[]>([])
const skipped = ref(0)
const packets = ref(0)
const expandFilters = ref(false)
const downloading = ref(false)
const downloadError = ref(false)
const unavailable = ref(false)
const capturedAt = ref('')
let buffer:CaptureRow[] = []
const opened = ref(new Set<CaptureRow>())
const visible = computed(()=>{
  const term = search.value.toLowerCase()
  const filtered = filterCapture(rows.value, source.value)
  if (!term) return filtered
  return filtered.filter(r=>{
    const values = r.masked ? [r.from,r.to,r.transport,r.method,String(r.code ?? '')]
      : [r.headers,r.from,r.to,r.transport,r.body]
    return values.some(s=>s.toLowerCase().includes(term))
  })
})
const display = (value:string)=>value.replaceAll('[redacted]',t('[скрыто]'))
function color(id:string) {
  let hash=0
  for (const c of id) hash=(hash*31+c.charCodeAt(0))|0
  return id ? 'hsl('+Math.abs(hash%360)+' 56% 43%)' : 'transparent'
}
function toggle(row:CaptureRow) {
  if (row.masked) return
  if (opened.value.has(row)) opened.value.delete(row)
  else opened.value.add(row)
}
function flush() {
  paused.value=false
  rows.value=buffer.slice()
}
function clear() {
  closeSocket()
  downloadError.value=false
  unavailable.value=false
  packets.value=0
  expandFilters.value=false
  buffer=[]
  opened.value.clear()
  skipped.value=0
  search.value=''
  source.value='all'
  flush()
}
let socket:WebSocket|undefined
let timer:ReturnType<typeof setInterval>|undefined
function closeSocket() {
  clearInterval(timer)
  const ws=socket
  socket=undefined
  ws?.close()
  downloading.value=false
}
function download() {
  if (!socket || socket.readyState!==WebSocket.OPEN || downloading.value || !packets.value) return
  downloadError.value=false
  downloading.value=true
  socket.send('pcap')
}
function save(file:Blob) {
  downloading.value=false
  const link=document.createElement('a')
  link.href=URL.createObjectURL(new Blob([file],{type:'application/vnd.tcpdump.pcap'}))
  link.download='voipmonitor-'+capturedAt.value+'.pcap'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),30000)
}
function finish(reason:CaptureEnd|'lost') {
  if (reason==='lost' || !packets.value || !can('pcap')) {
    closeSocket()
    unavailable.value=can('pcap') && !!packets.value
  }
  phase.value=reason
  flush()
}
function stop() {
  if (!socket) return
  if (socket.readyState !== WebSocket.OPEN) return finish('stopped')
  phase.value='stopping'
  socket.send('halt')
}
function start() {
  if (!ready.value || active.value || downloading.value || !options.value.success) return
  clear()
  capturedAt.value=new Date().toISOString().replace(/[:.]/g,'-')
  const filters=options.value.data
  phase.value='starting'
  const ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/api/live')
  socket=ws
  let deadline=0, last=Date.now()
  timer=setInterval(()=>{
    if (Date.now()-last > 35000) {
      if (active.value) finish('lost')
      else { closeSocket(); unavailable.value=true }
      return
    }
    remaining.value=Math.max(0,Math.ceil((deadline-Date.now())/1000))
  },250)
  ws.onopen=()=>{ if (socket===ws) ws.send('sniff '+JSON.stringify(filters)) }
  ws.onclose=()=>{
    if (socket!==ws) return
    if (active.value) finish('lost')
    else { closeSocket(); unavailable.value=true }
  }
  ws.onmessage=e=>{
    if (socket!==ws) return
    last=Date.now()
    if (e.data==='ping') { ws.send('pong'); return }
    if (e.data instanceof Blob) { if (downloading.value) save(e.data); return }
    const frame:CaptureFrame=JSON.parse(e.data)
    if (frame.state==='pcap-error') { downloading.value=false; downloadError.value=true; return }
    if (frame.state==='done') return finish(frame.reason)
    if (frame.state==='running') {
      if (phase.value!=='stopping') phase.value='running'
      deadline=Date.now()+frame.seconds*1000
      remaining.value=frame.seconds
    } else {
      buffer.push(...frame.rows)
      packets.value=frame.packets ?? 0
      skipped.value+=frame.skipped
      if (!paused.value) flush()
    }
  }
}
function leave() { if (socket) { if (active.value) finish('lost'); else closeSocket() } }
onMounted(()=>window.addEventListener('pagehide',leave))
onBeforeUnmount(()=>{ window.removeEventListener('pagehide',leave); leave() })
</script>

<template>
  <main class="compact-ui vm-list sniffer">
    <header class="vm-bar">
      <h1>{{ t('Захват SIP') }}</h1>
      <span class="vm-state" role="status" :class="{online:phase==='running',offline:failed}">
        {{ t(phase==='idle' && data && !data.available ? states.unavailable : states[phase]) }} <b v-if="phase==='running'">{{ remaining }} {{ t('с') }}</b>
      </span>
      <button v-if="packets && !active" class="action show-filters" :aria-expanded="expandFilters"
              :title="t('Фильтры')" :aria-label="t('Фильтры')" @click="expandFilters=!expandFilters">
        <SlidersHorizontal :size="14" />
      </button>
      <button v-if="phase==='running'" class="action pause" @click="paused ? flush() : paused=true">
        <Play v-if="paused" :size="13"/><Pause v-else :size="13"/>{{ t(paused?'Возобновить':'Пауза') }}
      </button>
      <button v-if="active" class="action stop" :disabled="phase==='stopping'" @click="stop"><Square :size="12"/>{{ t('Остановить') }}</button>
      <button v-else class="action primary" :disabled="!ready || !options.success || !!error || downloading" @click="start"><Play :size="13"/>{{ t('Начать захват') }}</button>
    </header>
    <form class="vm-bar filters" :class="{active,folded:packets && !expandFilters}" @submit.prevent="start">
      <fieldset :disabled="active">
        <label>{{ t('Сенсор') }}
          <select v-model="sensor" class="control"><option v-for="s of sensors" :key="s.id" :value="s.id">#{{ s.id }} · {{ s.name }}</option></select>
        </label>
        <label>IP<input v-model.trim="form.ip" class="control" maxlength="15" placeholder="192.0.2.1"></label>
        <label>{{ t('Порт') }}<input v-model="form.port" class="control" maxlength="5" inputmode="numeric" pattern="[0-9]{1,5}" placeholder="5060"></label>
        <span v-if="masked" class="mask-hint">{{ t('Номера скрыты') }}</span>
        <label v-else>{{ t('Номер') }}<input v-model.trim="form.number" class="control" maxlength="15" :placeholder="t('Номер или часть номера')"></label>
        <label>{{ t('Тип SIP') }}
          <select v-model="form.type" class="control"><option value="">{{ t('Все типы') }}</option><option v-for="m of sipTypes" :key="m">{{ m }}</option></select>
        </label>
        <label>{{ t('Секунды') }}
          <select v-model="form.seconds" class="control"><option v-for="n of [15,30,60,120]" :key="n" :value="n">{{ n }}</option></select>
        </label>
        <button type="button" class="action" :disabled="status==='pending'" :aria-label="t('Обновить')" :title="t('Обновить')" @click="refresh()"><RefreshCw :size="13"/></button>
      </fieldset>
    </form>
    <div class="vm-bar tools">
      <input v-model.trim="search" class="control" type="search" :placeholder="searchLabel" :aria-label="searchLabel">
      <CaptureSourceFilter v-model="source" :rows="rows" />
      <span>{{ t('Показано') }} <b>{{ visible.length }} / {{ rows.length }}</b></span>
      <span v-if="skipped">{{ t('Пропущено') }} {{ skipped }}</span>
      <span v-if="paused" class="warning">{{ t('Показ приостановлен. Захват продолжается.') }}</span>
      <button v-if="can('pcap')" class="action export" :disabled="!packets || unavailable || downloading || phase==='stopping'"
              :title="t('Все пакеты захвата, включая скрытые поиском и фильтром источника')" @click="download">
        <Download :size="13"/>{{ t('Скачать PCAP') }} ({{ packets }})
      </button>
      <button class="action" :disabled="active || downloading || (!rows.length && !packets)" @click="clear">{{ t('Очистить') }}</button>
    </div>
    <p v-if="unavailable || downloadError" class="vm-bar failed" role="alert">
      {{ t(unavailable?'Срок хранения PCAP истёк или соединение закрыто.':'Не удалось скачать PCAP. Повторите попытку.') }}
    </p>
    <p v-else-if="packets && can('pcap')" class="vm-bar warning">
      {{ t('В PCAP могут быть SIP Digest и содержимое MESSAGE. Файл доступен в этой вкладке до 5 минут после остановки.') }}
    </p>
    <p v-if="status!=='pending' && (error || !sensors.length)" class="vm-bar failed">{{ t(error?'Не удалось загрузить список сенсоров.':'Нет активных') }}</p>
    <p v-else-if="data && !data.available" class="vm-bar warning" role="status">{{ t('Захват недоступен. Укажите выделенные UID в VOIPUI_SNIFFER_UIDS и проверьте чтение их таблиц livepacket.') }}</p>
    <p v-else-if="!options.success" class="vm-bar warning">{{ t(filterWarning) }}</p>
    <p v-if="identity?.restricted" class="vm-bar">{{ t('Действуют ограничения пользователя и группы. Каждый пакет проверяется целиком, включая все сообщения TCP.') }}</p>
    <div class="vm-scroll">
      <div v-if="!visible.length" class="vm-empty"><Radio :size="20"/>
        <h2>{{ t(rows.length?'Нет совпадений':active?'Ожидание SIP-сообщений':'Сообщений нет') }}</h2>
      </div>
      <table v-else :aria-label="t('Сообщения SIP')">
        <thead><tr>
          <th style="width:152px">{{ t('Время') }} · {{ zoneLabel }}</th>
          <th style="width:16%">{{ t('Источник') }}</th><th style="width:16%">{{ t('Назначение') }}</th>
          <th style="width:83px">{{ t('Транспорт') }}</th>
          <th style="width:98px" :title="t('Источник захвата')">{{ t('Захват') }}</th>
          <th>{{ t(masked?'Метод SIP':'Сообщение SIP') }}</th>
          <template v-if="masked"><th style="width:10%">From</th><th style="width:10%">To</th></template>
          <th v-else style="width:18%">Call-ID</th>
        </tr></thead>
        <tbody>
          <template v-for="(row,i) in visible" :key="i">
            <tr class="packet" :class="{chosen:opened.has(row)}" @click="toggle(row)">
              <td v-if="row.masked" class="vm-name" :title="formatTime(row.time/1000,true)+' '+zoneLabel">
                {{ formatTime(row.time/1000) }}.{{ String(row.time%1000000).padStart(6,'0') }}
              </td>
              <td v-else class="vm-name" :style="{borderLeft:'4px solid '+color(row.callId)}">
                <button :aria-expanded="opened.has(row)" :title="formatTime(row.time/1000,true)+' '+zoneLabel">
                  <ChevronRight :size="13"/>{{ formatTime(row.time/1000) }}.{{ String(row.time%1000000).padStart(6,'0') }}
                </button>
              </td>
              <td :data-label="t('Источник')"><HostAddress :address="row.from" compact /></td>
              <td :data-label="t('Назначение')"><HostAddress :address="row.to" compact /></td>
              <td class="vm-status">{{ row.transport }}</td>
              <td :data-label="t('Захват')" :title="t('Источник определён по заголовкам кадра. ID отправителя HEP в PCAP отсутствует.')">{{ t(captureLabels[row.captureSource ?? 'unknown']) }}</td>
              <template v-if="row.masked">
                <td :data-label="t('Метод SIP')"><b v-if="row.code" :class="sipClass(row.code)">{{ row.code }}&nbsp;</b>{{ row.method || '—' }}</td>
                <td data-label="From">{{ row.caller || '—' }}</td>
                <td data-label="To">{{ row.called || '—' }}</td>
              </template>
              <template v-else>
                <td :data-label="t('Сообщение SIP')" :title="row.headers.split('\n')[0]"><b :class="sipClass(row.code)">{{ row.label }}</b> {{ row.code ? row.method : '' }}</td>
                <td data-label="Call-ID" :title="row.callId">{{ row.callId || '—' }}</td>
              </template>
            </tr>
            <tr v-if="!row.masked && opened.has(row)" class="detail"><td colspan="7">
              <strong v-if="row.truncated" class="warning">{{ t('Обрезано') }}</strong>
              <pre>{{ display(row.headers) }}<template v-if="row.body">{{ '\n\n'+display(row.body) }}</template></pre>
            </td></tr>
          </template>
        </tbody>
      </table>
    </div>
    <footer class="vm-bar">{{ t('Источник оценён по кадру.') }} {{ t('До 500 сообщений.') }} {{ t('Новый захват очистит список.') }} {{ t(masked ? 'Заголовки, содержимое SIP и PCAP недоступны. Исходные пакеты могут оставаться в двоичном журнале БД.' : 'Скрыты авторизация и содержимое MESSAGE. Исходные пакеты могут оставаться в двоичном журнале БД.') }}</footer>
  </main>
</template>

<style scoped>
.sniffer { font-variant-numeric:tabular-nums }
.vm-state { margin-right:auto }
.sniffer .show-filters { display:none }
.stop, .sniffer .failed { color:#ac1d36 }
.sniffer .warning { color:#8d5008 }
fieldset { display:grid; grid-template-columns:minmax(135px,190px) 140px 74px 164px 132px 82px auto; align-items:end; gap:6px; min-width:0 }
fieldset label { min-width:0; display:grid; gap:3px }
fieldset .control { min-width:0; width:100% }
.tools input { flex:1 1 165px; max-width:295px }
.tools .export { margin-left:auto }
.tools b { color:var(--ui-label) }
table { width:100%; text-align:left; white-space:nowrap }
.mask-hint { display:flex; align-items:center; min-height:28px; color:var(--ui-muted); font-size:12px }
.packet:has(button) { cursor:pointer }
.packet:hover, .packet.chosen { background:#e9f2ff }
.packet button { display:flex; align-items:center; gap:4px; font-size:12px; color:#1551ac }
.chosen svg { transform:rotate(90deg) }
.detail td { background:#f6f9fd; padding:6px 12px; white-space:normal }
pre { white-space:pre-wrap; overflow-wrap:anywhere; font:12px/1.45 Consolas,monospace }
footer { border-top:1px solid var(--ui-line); font-size:11px }
@container (max-width:890px) {
  fieldset { width:100%; grid-template-columns:repeat(3,minmax(0,1fr)) 34px }
  fieldset label:nth-child(3) { grid-column:3/5 }
  .detail td { grid-column:1/-1; min-width:0 }
  .vm-name { padding-left:4px }
  .packet button { min-height:30px }
}
@container (max-width:510px) {
  fieldset { grid-template-columns:minmax(0,1fr) minmax(0,1fr) 34px }
  fieldset label:nth-child(3) { grid-column:auto }
  fieldset label:nth-child(2), fieldset > :nth-child(4) { grid-column:2/4 }
  .sniffer .show-filters { display:flex }
  .sniffer .filters.active, .sniffer .filters.folded { display:none }
  .tools input { max-width:none; flex-basis:100% }
  .tools .capture-source { flex: 1 1 auto }
  .sniffer .tools .warning { order:1; flex-basis:100% }
  .vm-state { order:1; flex-basis:100% }
  h1 { margin-right:auto }
  .sniffer footer { max-height:44px; overflow:auto }
}
</style>
