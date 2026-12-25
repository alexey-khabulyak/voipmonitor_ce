<script setup lang="ts">
import { ChevronLeft, ChevronRight, ListFilter, MessagesSquare, RefreshCw } from '@lucide/vue'
import { z } from 'zod'
import { journalAccess } from '#shared/access'
import { messageMethods, needsHistoryRefresh, type HistoryUpdate, type MessagePage, type MessageRow } from '#shared/messages'
import { messageHeaders, messageHeaderRule, messageHeaderFragment, readMessageHeader } from '#shared/messageHeaders'

const { t }=useUiLanguage()
const { identity,can }=useAccess()
const masked=!!identity.value?.numberMask
const { zone,zoneLabel,formatTime, formatSensorTime } = useTimeZone()
provideIpAliases()
useHead(()=>({title:t('Сообщения SIP · VoIPmonitor')}))
const canSearchHeaders=can('directories') && !masked
const router=useRouter()
const defaults=()=>({hours:24,ip:'',number:'',code:'',sensorId:'',header:'',pattern:''})
const filters=reactive(defaults())
const { from,to,selectedPeriod,periodError }=useJournalPeriod(filters,zone)
const invalid=ref('')
const query=ref<Record<string,string|number|undefined>>({hours:24})
function restoreHeader() {
  const hash=window.location.hash
  const rule=canSearchHeaders ? readMessageHeader(hash) : undefined
  filters.header=rule?.name??''
  filters.pattern=rule?.pattern??''
  invalid.value=hash.startsWith('#header=') && !rule ? 'Проверьте ссылку и права на поиск по заголовкам сообщений.' : ''
  query.value.headerRule=rule ? rule.name+':'+rule.pattern : undefined
}
restoreHeader()
watch(router.currentRoute,route=>{
  if (route.path!=='/messages' || window.location.hash===messageHeaderFragment(String(query.value.headerRule??''))) return
  restoreHeader()
  go(1)
})
const transactionsOnly=computed(()=>messageHeaders.some(h=>h.name===filters.header && h.transactionsOnly))
const page=ref(1)
const access=identity.value ? journalAccess(identity.value) : 'none'
const methods=messageMethods.filter(m=>access==='all' || (m==='MESSAGE' ? access==='messages' : access==='transactions'))
const initial=methods.length===1 ? methods[0]! : ''
const method=ref<string>(initial)
const auto=ref(true)
const selected=shallowRef<MessageRow>()
const result=shallowRef<MessagePage>()
const scroll=ref<HTMLElement>()
const busy=ref(true)
const failed=ref(false)
const stream=ref<'connecting'|'ready'|'lost'|'offline'>('connecting')
const connection=useState<string>('connection')
const pages=computed(()=>Math.max(1,Math.ceil((result.value?.total??0)/25)))
const sensors=computed(()=>result.value?.sensors??[])
function sensorLabel(id:number|null) {
  const name=sensors.value.find(item=>item.id===id)?.name
  return id==null?'—':'#'+id+(name?' · '+name:'')
}
const live=computed(()=>auto.value && page.value===1 && !selected.value)
watchEffect(()=>{
  connection.value=failed.value || live.value && stream.value==='offline' ? 'БД недоступна'
    : live.value && stream.value==='lost' ? 'Переподключение' : result.value?'БД на связи':'Подключение'
})
let request:AbortController|undefined
let pending:HistoryUpdate|undefined
// The live channel reports its state right after the subscription. That first event starts the
// list, so opening the page runs one query. Without the channel the list loads after a short wait.
let started=false
let fallback:ReturnType<typeof setTimeout>|undefined
function start() {
  if (started) return false
  void load()
  return true
}
async function load(resetScroll=false,refresh=false) {
  started=true
  clearTimeout(fallback)
  request?.abort()
  const controller=request=new AbortController()
  busy.value=true
  pending=undefined
  if (resetScroll) { result.value=undefined; scroll.value?.scrollTo(0,0) }
  try {
    const data=await $fetch<MessagePage>('/api/messages',{query:{...query.value,page:page.value,method:method.value||undefined},
      headers:refresh?{'x-history-refresh':'1'}:stream.value==='connecting'?{'x-history-baseline':'1'}:undefined,
      signal:controller.signal,retry:0})
    if (controller.signal.aborted) return
    result.value=data
    failed.value=false
    // A shrinking result set can leave the list past its last page.
    if (page.value>pages.value) go(pages.value)
  } catch {
    if (!controller.signal.aborted) failed.value=true
  } finally {
    if (request===controller) {
      busy.value=false
      if (pending && live.value && needsHistoryRefresh(pending,result.value,failed.value)) void load(false,true)
    }
  }
}
onMounted(()=>{fallback=setTimeout(start,1000)})
onBeforeUnmount(()=>{clearTimeout(fallback);request?.abort();request=undefined})
useLiveChannel('messages.history',live,update=>{
  stream.value=!update?'lost':update.available?'ready':'offline'
  if (start() || !update?.available) return
  if (busy.value) pending=update
  else if (needsHistoryRefresh(update,result.value,failed.value)) void load(false,true)
})
function apply() {
  invalid.value=''
  const period=selectedPeriod()
  if (!period) return
  const {ip,number,code,sensorId}=filters
  if (ip && !z.ipv4().safeParse(ip).success) { invalid.value='Введите IPv4 целиком.';return }
  if (code && !/^(?:[1-6]\d{2}|none)$/.test(code)) { invalid.value='Введите код SIP от 100 до 699.';return }
  const headerRule=canSearchHeaders && filters.header ? filters.header+':'+(filters.pattern.trim()||'%') : ''
  if (headerRule && !messageHeaderRule(headerRule)) {
    invalid.value='Проверьте список или выражение R(). До 12 значений.'
    return
  }
  if (headerRule && !filters.pattern.trim()) filters.pattern='%'
  const hash=messageHeaderFragment(headerRule)
  if (hash!==window.location.hash) void router.replace('/messages'+hash)
  query.value={...period,headerRule:headerRule||undefined,...(ip?{ip}:{}),...(!masked && number?{number}:{}),...(code?{code}:{}),...(sensorId?{sensorId}:{})}
  go(1)
}
function go(next:number,type=method.value) {
  method.value=type
  page.value=next
  void load(true)
}
function reset() {
  Object.assign(filters,defaults())
  from.value=to.value=periodError.value=invalid.value=''
  method.value=initial
  apply()
}
function open(row:MessageRow) {
  if (!window.getSelection()?.toString()) selected.value=row
}
</script>

<template>
  <main class="compact-ui vm-list messages">
    <header class="vm-bar">
      <h1>{{ t('Сообщения SIP') }}</h1>
      <span>{{ t('Найдено') }} <b>{{ result?.total??'—' }}</b></span>
      <span v-if="result" class="stamp">{{ t('Обновлено в') }} {{ formatTime(result.updated) }} {{ zoneLabel }}</span>
      <label class="auto" :title="t('Автообновление работает только на первой странице')">
        <input v-model="auto" type="checkbox" class="accent-blue-600">
        {{ t(page===1?'Автообновление':'Авто · пауза') }}
      </label>
      <button class="action" :aria-label="t('Обновить')" :title="t('Обновить')" :disabled="busy" @click="load()">
        <RefreshCw :size="14" :class="{'animate-spin':busy}"/>
      </button>
    </header>
    <div class="vm-bar methods">
      <div role="group" :aria-label="t('Метод SIP')">
        <button v-for="name in (initial ? methods : ['',...methods])" :key="name" class="action" :aria-pressed="method===name"
                @click="go(1,name)">{{ name || t('Все') }}</button>
      </div>
      <div v-if="canSearchHeaders" class="header-filter">
        <select v-model="filters.header" name="headerName" form="message-search" class="control" :aria-label="t('Заголовок SIP')"
                @change="filters.pattern='';invalid=''">
          <option value="">{{ t('Заголовок SIP') }} · {{ t('Без фильтра') }}</option>
          <option v-for="h in messageHeaders" :key="h.name" :value="h.name">{{ t(h.label) }}</option>
        </select>
        <input v-if="filters.header" v-model.trim="filters.pattern" form="message-search" class="control" name="headerRule" type="search"
               maxlength="255" :aria-label="t('Значение или маска')" :placeholder="t('Значение или маска')"
               :title="t('Знак % заменяет любое число символов. Для Call-ID важен регистр.')" @input="invalid=''">
      </div>
      <div class="pager" v-if="pages>1 || page>1">
        <button class="action" :aria-label="t('Назад')" :disabled="page<=1||busy" @click="go(page-1)"><ChevronLeft :size="14"/></button>
        {{ page }} {{ t('из') }} {{ pages }}
        <button class="action" :aria-label="t('Далее')" :disabled="page>=pages||busy" @click="go(page+1)"><ChevronRight :size="14"/></button>
      </div>
    </div>
    <form id="message-search" class="vm-bar criteria" @submit.prevent="apply" @input="invalid=periodError=''">
      <select v-model="filters.hours" class="control" :aria-label="t('Период')">
        <option :value="1">{{ t('Последний час') }}</option><option :value="24">{{ t('За 24 часа') }}</option>
        <option :value="168">{{ t('За 7 дней') }}</option><option :value="720">{{ t('За 30 дней') }}</option>
        <option :value="0">{{ t('Интервал…') }}</option>
      </select>
      <select v-model="filters.sensorId" class="control" :aria-label="t('Сенсор')">
        <option value="">{{ t('Все сенсоры') }}</option>
        <option v-if="filters.sensorId && !sensors.some(s=>String(s.id)===filters.sensorId)" :value="filters.sensorId">#{{ filters.sensorId }}</option>
        <option v-for="s of sensors" :key="s.id" :value="String(s.id)">{{ sensorLabel(s.id) }}</option>
      </select>
      <span v-if="masked" class="mask-hint" :title="t('Поиск и сортировка по номерам и скрытым полям отключены.')">{{ t('Номера скрыты') }}</span>
      <input v-else v-model.trim="filters.number" type="search" class="control" maxlength="100" :aria-label="t('Номер')" :placeholder="t('Номер или часть номера')">
      <input v-model.trim="filters.ip" type="search" class="control" maxlength="15" :aria-label="t('IP любой стороны')" :placeholder="t('IP любой стороны')">
      <input v-model.trim="filters.code" class="control" type="search" inputmode="numeric" list="sip-codes" maxlength="4" :aria-label="t('Код SIP')" :placeholder="t('Код SIP')">
      <datalist id="sip-codes"><option value="none">{{ t('Без ответа') }}</option>
        <option v-for="code of [200,401,403,404,407,408,481,486,500,503]" :key="code" :value="code"/>
      </datalist>
      <div class="actions">
        <button class="action primary" :disabled="busy"><ListFilter :size="14"/>{{ t('Применить') }}</button>
        <button type="button" class="action" @click="reset">{{ t('Сбросить') }}</button>
      </div>
      <div v-if="!filters.hours" class="interval">
        <label>{{ t('С') }} <input v-model="from" required class="control" type="datetime-local" step="1"></label>
        <label>{{ t('До') }} <input v-model="to" required class="control" type="datetime-local" step="1"></label>
        {{ zoneLabel }} {{ t('· конец не включён') }}
      </div>
    </form>
    <p v-if="transactionsOnly" class="vm-bar" :class="{warning:method==='MESSAGE'}">
      {{ t(method==='MESSAGE' ? 'Для поиска по Call-ID и CSeq выберите другой метод.' : 'Для MESSAGE нет отдельных полей Call-ID и CSeq.') }}
    </p>
    <p v-if="periodError||invalid" class="vm-bar failed" role="alert">{{ t(periodError||invalid) }}</p>
    <p v-if="failed || live && stream==='offline'" class="vm-bar warning" role="alert">{{ t('История SIP недоступна. Проверьте подключение к БД и права чтения.') }}</p>
    <p v-else-if="live && stream==='lost'" class="vm-bar warning">{{ t('Показаны последние данные. Ждём обновления.') }}</p>
    <div ref="scroll" class="vm-scroll">
      <div v-if="!result?.rows.length" class="vm-empty">
        <MessagesSquare :size="20"/>
        <h2>{{ t(busy?'Загрузка…':failed || live && stream==='offline'?'БД недоступна':'Нет сообщений за выбранный период') }}</h2>
        <span v-if="!busy && !failed">{{ t('Измените период или условия поиска.') }}</span>
      </div>
      <table v-else :aria-label="t('Сообщения SIP')">
        <thead><tr>
          <th style="width:145px">{{ t('Время') }} · {{ zoneLabel }}</th>
          <th style="width:94px">{{ t('Метод SIP') }}</th>
          <th>{{ t('Номер A') }}</th><th>{{ t('Номер B') }}</th>
          <th style="width:15%">{{ t('IP A') }}</th><th style="width:15%">{{ t('IP B') }}</th>
          <th style="width:86px">{{ t('Код SIP') }}</th><th style="width:96px">{{ t('Отклик, мс') }}</th><th>{{ t('Сенсор') }}</th>
        </tr></thead>
        <tbody>
          <tr v-for="r of result.rows" :key="r.method+r.id+r.time" tabindex="0" aria-haspopup="dialog"
              :class="{chosen:selected===r}" @click="open(r)" @keydown.enter.prevent="selected=r" @keydown.space.prevent="selected=r">
            <td class="vm-name">{{ formatSensorTime(r.time,true) }}</td><td class="vm-status"><b>{{ r.method }}</b></td>
            <td :data-label="t('Номер A')" :title="r.caller||''">{{ r.caller||'—' }}</td>
            <td :data-label="t('Номер B')" :title="r.called||''">{{ r.called||'—' }}</td>
            <td :data-label="t('IP A')"><HostAddress :address="r.source" :port="r.sport" :show-port="!!r.sport" compact/></td>
            <td :data-label="t('IP B')"><HostAddress :address="r.destination" :port="r.dport" :show-port="!!r.dport" compact/></td>
            <td :data-label="t('Код SIP')"><b :class="sipClass(r.code)">{{ r.code||t('Без ответа') }}</b></td>
            <td :data-label="t('Отклик, мс')">{{ r.latency??'—' }}</td>
            <td :data-label="t('Сенсор')" :title="sensorLabel(r.sensorId)">{{ sensorLabel(r.sensorId) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <MessageDetails v-if="selected" :row="selected" :sensor="sensorLabel(selected.sensorId)" @close="selected=undefined"/>
  </main>
</template>

<style scoped>
.messages { font-variant-numeric:tabular-nums }
.auto,.methods div,.interval,.actions { display:flex; align-items:center; flex-wrap:wrap; gap:5px }
.auto,.pager { margin-left:auto }
.header-filter { max-width:100%; min-width:0 }
.header-filter .control { min-width:0; max-width:100%; flex:1 1 150px }
.header-filter input { width:210px }
.methods button[aria-pressed=true] { color:#164eac; background:#e8f1ff; border-color:#c4d7f0 }
.messages .criteria { display:grid; grid-template-columns:125px minmax(120px,185px) minmax(125px,200px) minmax(120px,165px) 96px auto; gap:5px }
.criteria .control { width:100%; min-width:0 }
.mask-hint { color:var(--ui-muted); font-size:12px }
.interval { grid-column:1/-1; gap:8px }
.interval .control { width:210px }
.messages .warning { background:#fff8e6; color:#864400 }
.messages .failed { color:#bb3447 }
table { width:100%; min-width:980px; white-space:nowrap; text-align:left }
tbody tr { cursor:pointer }
tbody tr:hover,tbody tr.chosen { background:#e9f2ff }
tbody tr:focus-visible { outline:2px solid #2161bf; outline-offset:-2px }
@container (max-width:970px) {
  .messages .criteria { grid-template-columns:repeat(3,minmax(0,1fr)) }
}
@container (max-width:890px) { table { min-width:0 } }
@container (max-width:620px) {
  .messages .criteria { grid-template-columns:repeat(2,minmax(0,1fr)) }
  .header-filter { width:100% }
  .stamp { display:none }
  .actions { grid-column:1/-1 }
  .actions button { flex:1 }
  .criteria > input:last-of-type { grid-column:1/-1 }
  .methods .action { font-size:11px; padding-inline:5px }
  .methods div { gap:3px }
}
</style>
