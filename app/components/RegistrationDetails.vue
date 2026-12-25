<script setup lang="ts">
const { can, identity } = useAccess()
const masked = !!identity.value?.numberMask
import { ChevronLeft, ChevronRight, ExternalLink, RadioTower } from '@lucide/vue'
import { callFragment } from '#shared/cdrLinks'
import { sipAddress, type RegistrationTab, type RegistrationView } from '#shared/registrations'
import { registrationLabel, registrationSensor, type RegistrationRow } from '~/utils/registration'

const props = defineProps<{ row: RegistrationRow, view: RegistrationView }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useUiLanguage()
const { formatTime, formatSensorTime, zoneLabel } = useTimeZone()
const tabs = { overview:'Обзор', history:'История', failed:'Ошибки', calls:'Звонки (CDR)' } as const
const tab = ref<RegistrationTab>('overview')
const days = ref(7)
const page = ref(1)
const callsBySubscriber = ref(false)
const ignoreSourcePort = ref(false)
const scope = computed(() => {
  if (tab.value === 'calls' && callsBySubscriber.value) return 'subscriber'
  if ((tab.value === 'history' || tab.value === 'failed') && ignoreSourcePort.value) return 'contact'
  return 'endpoint'
})
const { data: response, error, status, refresh, clear } = useFetch('/api/registrations/details', {
  query: { view: props.view, id: props.row.id, time: props.row.time, sensorId: props.row.sensorId ?? undefined,
    tab, days, page, scope },
  retry: 0,
})
onBeforeUnmount(() => clear())
const data = computed(() => response.value && 'events' in response.value ? response.value : undefined)
const full = computed(() => !masked && response.value && 'sip' in response.value ? response.value : undefined)
const technical = computed(() => masked && response.value && 'technical' in response.value ? response.value.technical : undefined)
const overview = computed(() => technical.value ?? props.row)
const sip = computed(() => full.value?.sip)
const captureUrl = computed(() => '/api/registrations/pcap?' + new URLSearchParams({
  view:props.view, id:String(props.row.id), time:props.row.time,
  ...(props.row.sensorId == null ? {} : { sensorId:String(props.row.sensorId) }),
}))
const scroll = ref<HTMLElement>()
watch([tab, days, scope], () => { page.value = 1 }, { flush:'sync' })
watch([page, tab, days, scope], () => scroll.value?.scrollTo(0,0))
const stale = computed(() => error.value?.statusCode === 404)
const isCalls = computed(() => tab.value === 'calls')
const same = (id: string, time: string) => props.view === tab.value && String(id) === String(props.row.id) && time === props.row.time
</script>

<template>
  <Dialog visible modal class="compact-ui vm-dialog registration-dialog" :style="{ width:'850px' }"
          :pt="{ mask:{ class:'vm-mask' } }" :draggable="false" aria-labelledby="registration-title"
          @update:visible="emit('close')" :close-button-props="{ 'aria-label':t('Закрыть'), severity:'secondary', text:true }">
    <template #header>
      <h2 class="p-dialog-title" id="registration-title"><RadioTower :size="15" />{{ t('Детали регистрации') }}</h2>
      <span class="identifier">{{ t(view === 'active' ? 'Активные' : tabs[view]) }} #{{ row.id }}</span>
    </template>
    <div class="detail">
      <div class="summary">
        <strong>{{ masked ? row.number || '—' : sipAddress(row.number || row.username, row.domain) }}</strong>
        <span class="status" :class="{ failed: [2,4].includes(overview.state), answered: overview.remaining !== 0 && [1,3].includes(overview.state) }">
          {{ t(registrationLabel(overview, view)) }}
        </span>
        <time>{{ formatSensorTime(row.time, true) }} {{ zoneLabel }}</time>
      </div>
      <nav :aria-label="t('Разделы регистрации')">
        <template v-for="(label, key) in tabs" :key="key">
          <button v-if="key !== 'calls' || can('calls')" type="button" :aria-pressed="tab === key" @click="tab = key">{{ t(label) }}</button>
        </template>
      </nav>
      <div v-if="tab !== 'overview'" class="tools">
        <template v-if="isCalls">
          <button class="action" :aria-pressed="!callsBySubscriber" @click="callsBySubscriber = false">{{ t('По адресу устройства') }}</button>
          <button class="action" :aria-pressed="callsBySubscriber" @click="callsBySubscriber = true">{{ t('По абоненту') }}</button>
        </template>
        <label v-else class="port-option"><input v-model="ignoreSourcePort" type="checkbox" class="accent-blue-600" />{{ t('Без учёта порта источника') }}</label>
        <select v-model.number="days" class="control" :aria-label="t('Период вокруг регистрации')">
          <option :value="1">± {{ t('1 день') }}</option>
          <option :value="7">± {{ t('7 дней') }}</option>
          <option :value="30">± {{ t('30 дней') }}</option>
        </select>
        <div class="paging">
          <button class="action" :disabled="page === 1 || status === 'pending'" :aria-label="t('Назад')" @click="page--"><ChevronLeft :size="14" /></button>
          {{ page }}
          <button class="action" :disabled="!data?.more || status !== 'success'" :aria-label="t('Далее')" @click="page++"><ChevronRight :size="14" /></button>
        </div>
      </div>
      <div v-if="error" class="message failed" role="alert">
        {{ stale ? t('Запись изменилась или недоступна. Закройте карточку и обновите список.') : t('Не удалось получить данные. Повторите запрос.') }}
        <button v-if="!stale" class="action" @click="refresh()">{{ t('Повторить') }}</button>
      </div>
      <div v-else-if="status === 'pending' || (!data && !technical)" class="message" role="status">{{ t('Загрузка…') }}</div>
      <template v-else-if="tab === 'overview'">
        <dl>
          <template v-if="sip">
            <div><dt>From</dt><dd>{{ sipAddress(sip.fromNumber, sip.fromDomain) }}<small v-if="sip.fromName"> · {{ sip.fromName }}</small></dd></div>
            <div><dt>To</dt><dd>{{ sipAddress(sip.toNumber, row.domain) }}</dd></div>
            <div><dt>Contact</dt><dd>{{ sipAddress(sip.contactNumber, sip.contactDomain) }}</dd></div>
            <div><dt>Realm</dt><dd>{{ sip.realm || '—' }}</dd></div>
            <div><dt>{{ t('Логин') }}</dt><dd>{{ row.username || '—' }}</dd></div>
          </template>
          <div><dt>{{ t('Сенсор') }}</dt><dd>{{ registrationSensor(row) }}</dd></div>
          <div><dt>{{ t('Источник') }}</dt><dd>
            <template v-if="masked">{{ overview.source || '—' }}</template>
            <HostAddress v-else :address="row.source" />
          </dd></div>
          <div><dt>{{ t('Регистратор') }}</dt><dd>
            <template v-if="masked">{{ overview.registrar || '—' }}</template>
            <HostAddress v-else :address="row.registrar" />
          </dd></div>
          <div v-if="view === 'failed'"><dt>{{ t('Попытки') }}</dt><dd>{{ overview.counter ?? '—' }}</dd></div>
          <div v-else><dt>{{ t('Срок, с') }}</dt><dd>{{ overview.expires ?? '—' }}</dd></div>
          <div v-if="technical && view === 'active'"><dt>{{ t('Осталось, с') }}</dt><dd>{{ technical.remaining ?? '—' }}</dd></div>
          <div v-if="view === 'active'"><dt>{{ t('Срок до') }}</dt><dd>{{ overview.expiresAt != null ? formatTime(overview.expiresAt, true) + ' ' + zoneLabel : '—' }}</dd></div>
          <div v-if="!masked" class="wide"><dt>User-Agent</dt><dd>{{ row.agent || '—' }}</dd></div>
        </dl>
        <div v-if="can('pcap') && full?.capture === 'saved'" class="tools capture">
          <PcapDownload registration :url="captureUrl" :filename="'register-' + view + '-' + row.id + '.pcap'" />
          <span v-if="view === 'failed' && (row.counter ?? 0) > 1">{{ t('В файле один обмен REGISTER из группы отказов.') }}</span>
        </div>
        <p v-else-if="full && can('pcap')" class="note capture">{{ t(full.capture === 'expired' ? 'Срок истёк по таймеру. Отдельного PCAP нет.'
          : full.capture === 'unsupported' ? 'Формат хранения PCAP не поддерживается.' : 'Сенсор не сохранил PCAP этой регистрации.') }}</p>
        <p v-if="masked" class="note">{{ t('При маскировании номеров заголовки SIP и PCAP недоступны.') }}</p>
        <p v-else-if="view !== 'active'" class="note">{{ t('В архиве доступен только номер From. Время истечения из активного списка не сохраняется.') }}</p>
      </template>
      <template v-else-if="data">
        <p class="note">
          {{ formatTime(data.from,true) }} – {{ formatTime(data.to,true) }} {{ zoneLabel }} ·
          {{ isCalls ? (scope === 'endpoint' ? t('Совпадают сенсор, номер, домен и IP с портом на той же стороне звонка.')
            : t('Возможные совпадения по сенсору, номеру и домену. У абонента может быть несколько устройств.'))
            : ignoreSourcePort ? t('Возможные совпадения по сенсору, To, Contact, IP источника и регистратору. Порт источника может отличаться.')
            : t('Совпадают сенсор, To, Contact, источник и регистратор.') }}
        </p>
        <div v-if="data.incomplete" class="message">{{ t('Недостаточно данных для сопоставления.') }}</div>
        <div v-else-if="!data.calls.length && !data.events.length" class="message">
          {{ t('Совпадений не найдено') }}
          <button v-if="isCalls && !callsBySubscriber" class="action" @click="callsBySubscriber = true">{{ t('Искать по абоненту') }}</button>
          <button v-if="!isCalls && !ignoreSourcePort" class="action" @click="ignoreSourcePort = true">{{ t('Проверить другие порты') }}</button>
        </div>
        <div v-else ref="scroll" class="related" :class="{ masked }">
          <template v-if="isCalls">
            <div class="line call head"><span>CDR</span><span>{{ t('Время') }}</span><span>{{ t('Откуда · A') }}</span><span>{{ t('Куда · B') }}</span><span>SIP</span><span>{{ t('Длительность') }}</span><span>{{ t('Совпадение') }}</span></div>
            <RelatedCdrLink v-for="c in data.calls" :key="callFragment(c)" :row="c" class="line call">
              <strong>#{{ c.ID }} <ExternalLink v-if="can('details')" :size="11" /></strong><time>{{ formatSensorTime(c.calldate,true) }}</time>
              <span class="side">{{ c.caller || '—' }}</span><span class="side">{{ c.called || '—' }}</span>
              <span :class="sipClass(c.lastSIPresponseNum)">{{ c.lastSIPresponseNum ?? '—' }}</span><span>{{ duration(c.duration) }}</span>
              <span class="match">{{ c.endpoint ? t('IP и порт') : t('Абонент') }}</span>
            </RelatedCdrLink>
          </template>
          <template v-else>
            <div class="line event head"><span>ID</span><span>{{ t('Время') }}</span><span>{{ t('Статус') }}</span>
              <span>{{ tab === 'failed' ? t('Попытки') : t('Срок, с') }}</span><span>{{ t('Источник') }}</span><span v-if="!masked">User-Agent</span></div>
            <div v-for="item in data.events" :key="item.id + item.time" class="line event" :class="{ current:same(item.id,item.time) }">
              <strong>#{{ item.id }}</strong><time>{{ formatSensorTime(item.time,true) }}</time>
              <span :class="{ failed:[2,4].includes(item.state), answered:[1,3].includes(item.state) }">{{ t(registrationLabel(item, 'history')) }}</span>
              <span :data-label="tab === 'failed' ? t('Попытки') : t('Срок, с')">{{ (tab === 'failed' ? item.counter : item.expires) ?? '—' }}</span>
              <span class="origin">{{ item.source || '—' }}</span>
              <span v-if="!masked" class="ua">{{ item.agent || '—' }}</span>
            </div>
          </template>
        </div>
      </template>
    </div>
  </Dialog>
</template>

<style scoped>
h2, .summary, nav, .tools, .paging, .message { display:flex; align-items:center; gap:6px; flex-wrap:wrap }
.identifier { flex:1; margin-left:12px; font-size:12px; color:var(--ui-muted); overflow-wrap:anywhere }
.detail { color:var(--ui-label); font-size:12px; font-variant-numeric:tabular-nums; overflow-wrap:anywhere }
.summary { padding:8px 10px; gap:6px 16px }
.summary strong { font-size:14px; color:#17243b }
.summary time, .paging { margin-left:auto }
.status { font-weight:600 }
nav, .tools, .note, .summary, dl > div, .line { border-bottom:1px solid var(--ui-line) }
nav { background:var(--ui-toolbar); border-top:1px solid var(--ui-line); padding-inline:5px; gap:0 }
nav button { min-height:30px; padding:0 12px; border-bottom:2px solid transparent }
nav button:hover, a.line:hover, .current { background:#e9f2ff }
nav button[aria-pressed=true] { border-color:#2161bf; font-weight:600; color:#1551ac }
button:focus-visible, a:focus-visible { outline-offset:-2px }
dl { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)) }
dl > div { display:grid; grid-template-columns:105px minmax(0,1fr) }
dt, dd { padding:5px 9px }
dt { color:var(--ui-muted); background:#f6f9fc }
dd { user-select:text }
small { color:var(--ui-muted); font-size:inherit }
.wide { grid-column:1 / -1 }
.tools, .note { padding:5px 9px }
.note { color:var(--ui-muted); background:#f8fafc }
.tools select { width:auto }
.capture { color:var(--ui-muted) }
.capture :deep([role=alert]) { color:#b42318 }
.capture :deep(button) { flex-shrink:0 }
.port-option { display:flex; align-items:center; gap:5px; cursor:pointer; min-height:28px }
.tools button[aria-pressed=true] { background:#e8f1ff; color:#154eaa; border-color:#a1bbdf }
.paging button { padding:0; width:28px }
.message { padding:22px 10px; justify-content:center }
.related { max-height:46dvh; overflow:auto }
.line { display:grid; align-items:center; gap:4px 8px; padding:4px 9px; min-height:26px }
.call { grid-template-columns:76px 135px 1fr 1fr 40px 90px 85px }
.event { grid-template-columns:68px 132px 136px 70px 144px 1fr }
.head { background:var(--ui-heading); font-weight:600; position:sticky; top:0 }
a strong { color:#1551ac }
a svg { display:inline; vertical-align:baseline }
@media(min-width:731px) {
  .masked .event { grid-template-columns:1fr 1.4fr 1.3fr 1fr 1.5fr }
}
@media(max-width:730px) {
  dl { grid-template-columns:1fr }
  nav button { min-height:34px; padding:0 6px; flex:1 }
  .paging button { width:34px }
  .line { padding-block:6px }
  .line.head { display:none }
  .event { grid-template-columns:1fr auto }
  .ua, .origin { grid-column:1 / -1; color:var(--ui-muted) }
  .event [data-label]::before { content:attr(data-label) ' · '; color:var(--ui-muted) }
  .call { grid-template-columns:1fr 1fr auto }
  .call time { grid-column:2 / -1; justify-self:end }
  .side { grid-column:1 / 3 }
  .side:nth-child(3)::before { content:'A · ' }
  .side:nth-child(4)::before { content:'B · ' }
  .call > :nth-child(5) { grid-area:2 / 3 }
  .call > :nth-child(6) { grid-area:3 / 3 }
  .match { grid-column:1 / -1; color:var(--ui-muted) }
}
@media(max-width:495px) {
  nav:has(> button:nth-child(4)) { display:grid; grid-template-columns:1fr 1fr }
  .summary time { margin-left:0 }
  .summary strong { width:100% }
  .identifier { display:none }
  .tools { gap:4px }
  .tools button[aria-pressed] { flex:1 1 43%; padding-inline:2px; height:auto; min-height:34px; white-space:normal }
  .tools select { min-height:34px }
  dl > div { grid-template-columns:98px minmax(0,1fr) }
  dt, dd { padding:6px }
}
</style>
