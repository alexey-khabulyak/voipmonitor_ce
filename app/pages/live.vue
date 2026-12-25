<script setup lang="ts">
import { List, ChartBar, Map as MapIcon, Pause, Play, PhoneCall, Columns3, SlidersHorizontal, Search, X } from '@lucide/vue'
import { canViewLiveMap } from '#shared/access'
import type { LiveSelection } from '~/utils/liveDistribution'
import { liveState, type LiveCall, type LiveStatus } from '#shared/live'

const { t } = useUiLanguage()
const { identity } = useAccess()
const mapOnly = computed(() => canViewLiveMap(identity.value) && !identity.value?.grants.includes('live'))
const masked = !!identity.value?.numberMask
const { formatTime, zoneLabel } = useTimeZone()
useHead(() => ({ title:t('Активные звонки · VoIPmonitor') }))
const { data:aliases, refresh:refreshAliases, status:aliasStatus } = provideIpAliases()
const views = [
  { id:'list', label:'Список', icon:List },
  { id:'charts', label:'Графики', icon:ChartBar },
  { id:'map', label:'Карта', icon:MapIcon }
] as const
const mapAllowed = computed(() => canViewLiveMap(identity.value))
const availableViews = computed(() => views.filter(item => item.id !== 'map' || mapAllowed.value))
const view = ref<typeof views[number]['id']>('list')
function inspect(group: LiveSelection) {
  Object.assign(filters,group)
  view.value = 'list'
}
const running = ref(true)
const connectedOnly = ref(false)
const source = shallowRef<LiveStatus>()
const connection = useState<string>('connection')
const phase = ref<'waiting' | 'ready' | 'retry'>('waiting')
const calls = new Map<string, LiveCall & { received:number }>()
const rows = shallowRef<Array<LiveCall & { received:number }>>([])
const selected = shallowRef<LiveCall & { received:number }>()
function openCall(row:LiveCall & { received:number }, keyboard = false) {
  if (keyboard || !window.getSelection()?.toString()) selected.value = row
}
const now = ref(0)
let timer: ReturnType<typeof setInterval> | undefined
const connected = computed(() => rows.value.filter(r => r.connected))
const filters = reactive(emptyLiveFilters())
const fields = liveFilterKeys(masked)
const draft = ref(emptyLiveFilters())
const editing = ref(false)
const configuring = ref(false)
const activeFields = computed(() => fields.filter(key => filters[key]))
const filtered = computed(() => !!(filters.search || filters.sensor || activeFields.value.length))
const visible = computed(() => {
  const list = connectedOnly.value ? connected.value : rows.value
  return filtered.value ? list.filter(liveMatcher(filters)) : list
})
function reset() {
  Object.assign(filters,emptyLiveFilters())
  connectedOnly.value = false
}
function editFilters() {
  draft.value = { ...filters }
  editing.value = true
}
function apply() {
  for (const key of fields) filters[key] = draft.value[key].trim()
  editing.value = false
}
const settingsKey = masked ? 'voipmonitor.live.columns.masked' : 'voipmonitor.live.columns'
const defaults = () => liveColumns(masked)
const columns = usePersonalColumns('liveColumns',settingsKey,defaults)
const displayed = computed(() => columns.value.filter(c => c.visible))
const layout = computed(() => journalLayout(displayed.value,defaults()))
const failed = computed(() => source.value?.failed ?? [])
const limited = computed(() => source.value?.limited ?? [])

watch(running, enabled => { if (enabled) phase.value = 'waiting' }, { flush:'sync' })
watchEffect(() => {
  clearInterval(timer)
  if (mapOnly.value) return
  const active = running.value && phase.value === 'ready'
  connection.value = !running.value ? 'Пауза' : phase.value === 'waiting' ? 'Подключение'
    : phase.value === 'retry' ? 'Переподключение' : !source.value?.available ? 'Сенсор недоступен'
    : failed.value.length ? 'Часть сенсоров недоступна' : 'Сенсоры на связи'
  if (active && rows.value.length) timer = setInterval(() => { now.value = performance.now() },1000)
})
onBeforeUnmount(() => clearInterval(timer))

useLiveChannel('calls.active',computed(() => running.value && !mapOnly.value), update => {
  if (!update) { phase.value = 'retry'; return }
  if (update.type === 'snapshot') calls.clear()
  const received = performance.now()
  for (const id of update.removed) calls.delete(id)
  for (const row of update.rows) calls.set(row.id,{ ...row, received })
  if (selected.value) selected.value = calls.get(selected.value.id) ?? selected.value
  rows.value = [...calls.values()].sort((a,b) => b.started - a.started || a.id.localeCompare(b.id))
  source.value = update.status
  now.value = received
  phase.value = 'ready'
})
</script>

<template>
  <LazyLiveMapOnly v-if="mapOnly" />
  <main v-else class="compact-ui vm-list live">
    <header class="vm-bar">
      <h1>{{ t('Активные звонки') }}</h1>
      <span>{{ t('Всего') }} <b>{{ source?.available ? rows.length : '—' }}</b></span>
      <span>{{ t('В разговоре') }} <b class="answered">{{ source?.available ? connected.length : '—' }}</b></span>
      <label><input v-model="connectedOnly" type="checkbox" class="accent-blue-600"> {{ t('Только соединённые') }}</label>
      <span class="vm-state" :class="{ online:running && phase==='ready' && source?.available, offline:running && (phase==='retry' || (phase==='ready' && !source?.available)) }" role="status">
        {{ t(!running ? 'Пауза' : phase === 'retry' ? 'Переподключение' : phase === 'waiting' ? 'Подключение' : !source?.available ? 'Сенсор недоступен' : 'В реальном времени') }}
      </span>
      <button class="action" @click="running = !running">
        <Pause v-if="running" :size="13" /><Play v-else :size="13" />
        {{ t(running ? 'Пауза' : 'Возобновить') }}
      </button>
      <div class="views" role="group" :aria-label="t('Вид активных звонков')">
        <button v-for="item in availableViews" :key="item.id" class="action" :class="{selected:view === item.id}"
                :aria-pressed="view === item.id" @click="view = item.id">
          <component :is="item.icon" :size="14" />{{ t(item.label) }}
        </button>
      </div>
    </header>
    <div class="vm-bar filters">
      <span v-if="masked" class="mask-hint" :title="t('Поиск и сортировка по номерам и скрытым полям отключены.')">{{ t('Номера скрыты') }}</span>
      <label v-else class="find"><Search :size="14" />
        <input v-model.trim="filters.search" class="control" type="search" maxlength="1024"
               :aria-label="t('Поиск по активным звонкам')" :placeholder="t('Номер, IP, прокси, сенсор или Call-ID')">
      </label>
      <select v-model="filters.sensor" class="control" :aria-label="t('Сенсор')">
        <option value="">{{ t('Все сенсоры') }}</option>
        <option v-if="filters.sensor && !source?.sensors.some(s => String(s.id) === filters.sensor)" :value="filters.sensor">#{{ filters.sensor }}</option>
        <option v-for="sensor in source?.sensors" :key="sensor.id" :value="String(sensor.id)">{{ sensor.id ? '#'+sensor.id : '—' }} · {{ sensor.name }}</option>
      </select>
      <button class="action" :class="{ selected:activeFields.length }" @click="editFilters">
        <SlidersHorizontal :size="14" />{{ t('Фильтры') }}<span v-if="activeFields.length">{{ activeFields.length }}</span>
      </button>
      <button class="action" :disabled="!filtered && !connectedOnly" @click="reset">{{ t('Сбросить') }}</button>
      <span class="count">{{ t('Найдено') }} <b>{{ source?.available ? visible.length : '—' }}</b></span>
      <button v-if="view === 'list'" class="action columns" @click="configuring = true"><Columns3 :size="14" />{{ t('Столбцы') }}</button>
    </div>
    <div v-if="activeFields.length" class="vm-bar chips" :aria-label="t('Активные фильтры')">
      <button v-for="key in activeFields" :key="key" class="action selected" :title="filters[key]"
              :aria-label="t('Удалить фильтр') + ' · ' + t(liveFields[key])" @click="filters[key] = ''">
        <span>{{ t(liveFields[key]) }} · {{ filters[key] }}</span><X :size="12" />
      </button>
    </div>
    <p class="vm-bar notice" v-if="phase !== 'ready' && source" role="status">{{ t('Показаны последние данные. Ждём обновления.') }}</p>
    <p class="vm-bar notice" v-if="failed.length" role="alert">{{ t('Недоступные сенсоры') }} · {{ failed.join(', ') }}</p>
    <p class="vm-bar notice" v-if="limited.length">{{ t('Сенсор вернул часть звонков') }} · {{ limited.join(', ') }}</p>
    <div :key="view" class="vm-scroll">
      <div v-if="!source || !source.available || !visible.length" class="vm-empty">
        <PhoneCall :size="20" />
        <h2>{{ t(!running && !source ? 'Пауза' : !source ? (phase === 'retry' ? 'Переподключение' : 'Подключение')
          : !source.available ? 'Нет данных от сенсоров' : filtered ? 'Совпадений не найдено' : connectedOnly ? 'Нет соединённых звонков' : 'Нет активных звонков') }}</h2>
      </div>
      <LiveCharts v-else-if="view === 'charts'" :rows="visible" @select="inspect" />
      <LazyLiveMap v-else-if="view === 'map' && mapAllowed" :rows="visible" :aliases="aliases?.rows ?? []" :database="source.database"
                   :status="aliasStatus" @refresh="refreshAliases()" @select="inspect" />
      <table v-else :style="{ '--minimum':layout.minimum + 'px' }" :aria-label="t('Активные звонки')">
        <thead><tr>
          <th v-for="col in displayed" :key="col.key" :style="{ width: layout.flexible.has(col.key) ? 'auto' : col.width + 'px' }"
              :title="col.key === 'started' ? zoneLabel : t(col.label)">
            {{ t(col.label) }}{{ col.key === 'started' ? ' · ' + zoneLabel : '' }}
          </th>
        </tr></thead>
        <tbody>
          <tr v-for="row in visible" :key="row.id" tabindex="0"
              :aria-label="t('Детали активного звонка') + ' · ' + row.caller + ' → ' + row.called"
              aria-haspopup="dialog" :class="{ chosen:row.id === selected?.id }" @click="openCall(row)"
              @keydown.enter.prevent="openCall(row,true)" @keydown.space.prevent="openCall(row,true)">
            <td v-for="col in displayed" :key="col.key" :data-label="t(col.label)" :class="col.key">
              <span v-if="col.key === 'started'" :title="formatTime(row.started,true) + ' ' + zoneLabel">{{ formatTime(row.started) }} <small>{{ zoneLabel }}</small></span>
              <span v-else-if="col.key === 'state'" :title="t(liveState(row))">
                <strong :class="sipClass(row.code)">{{ row.code ?? '—' }}</strong> {{ t(liveState(row)) }}
              </span>
              <span v-else-if="col.key === 'elapsed'">{{ duration(row.seconds + Math.floor((now - row.received) / 1000)) }}</span>
              <template v-else-if="col.key === 'source' || col.key === 'destination'">
                <HostAddress v-if="row[col.key]" :address="row[col.key]" /><span v-else>—</span>
              </template>
              <span v-else-if="col.key === 'sensor'" :title="row.sensor">{{ row.sensorId ? '#'+row.sensorId : '—' }} · {{ row.sensor }}</span>
              <span v-else-if="col.key === 'proxy'" :title="row.proxies.join(', ')">{{ row.proxies.join(', ') || '—' }}</span>
              <span v-else :title="row[col.key]">{{ row[col.key] || '—' }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <LiveCallDetails v-if="selected" :row="selected" :now="now" :running="running" :online="phase === 'ready'"
                     @resume="running = true" @close="selected = undefined" />
    <CdrColumns v-model="columns" v-model:visible="configuring" :defaults="defaults" title="Столбцы активных звонков" />
    <Dialog v-model:visible="editing" modal class="compact-ui vm-dialog" :header="t('Фильтры активных звонков')"
            :pt="{ mask:{ class:'vm-mask' } }" :style="{ width:'510px' }" :draggable="false"
            :close-button-props="{ 'aria-label':t('Закрыть'), severity:'secondary', text:true }">
      <form class="conditions" @submit.prevent="apply">
        <label v-for="key in fields" :key="key">{{ t(liveFields[key]) }}
          <input v-model="draft[key]" class="control" type="search" maxlength="1024" autocomplete="off">
        </label>
        <p v-if="masked">{{ t('Укажите IP и прокси целиком. Все условия должны совпасть в одном плече.') }}</p>
        <p v-else>{{ t('Все условия должны совпасть в одном плече. Номера и Call-ID ищутся по фрагменту с учётом регистра, IP и прокси — целиком.') }}</p>
        <div>
          <button type="button" class="action" @click="draft = emptyLiveFilters()">{{ t('Сбросить') }}</button>
          <button type="button" class="action" @click="editing = false">{{ t('Отмена') }}</button>
          <button class="action primary">{{ t('Применить') }}</button>
        </div>
      </form>
    </Dialog>
  </main>
</template>

<style scoped>
.live { font-variant-numeric:tabular-nums }
.views { display:flex }
.views .action { border-radius:0 }
.views .action:first-child { border-radius:4px 0 0 4px }
.views .action:last-child { border-radius:0 4px 4px 0 }
.views .action + .action { margin-left:-1px }
.views .action.selected, .views .action:focus-visible { z-index:1 }
header b { color:var(--ui-label); margin-left:3px }
header label { display:flex; gap:5px; align-items:center; cursor:pointer }
.vm-state { margin-left:auto }
.live .notice { background:#fff8e6; color:#864400; overflow-wrap:anywhere }
table { width:100%; min-width:var(--minimum); white-space:nowrap; text-align:left }
tbody tr[tabindex] { cursor:pointer }
tbody tr.chosen, tbody tr:hover { background:#e9f2ff }
tbody tr:focus-visible { outline:2px solid #2161bf; outline-offset:-2px }
.state strong { margin-right:4px }
.caller { font-weight:600 }
.callId, .proxy { user-select:text }
small { display:none; font-size:inherit }
.filters { gap:5px }
.mask-hint { color:var(--ui-muted); font-size:12px }
.find { flex:1 1 270px; max-width:370px; position:relative }
.find svg { position:absolute; left:8px; top:50%; transform:translateY(-50%) }
.find input.control { padding-left:27px }
.filters select { width:155px }
.count { margin-left:6px }
.columns { margin-left:auto }
.selected { color:#164eac; background:#e8f1ff; border-color:#c4d7f0 }
.chips { max-height:84px; overflow:auto }
.chips button { max-width:min(100%,290px); height:23px }
.chips span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.chips svg { flex-shrink:0 }
.conditions { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; padding:10px; font-size:12px }
.conditions label { display:grid; gap:3px; min-width:0 }
.conditions p, .conditions div { grid-column:1 / -1; color:var(--ui-muted) }
.conditions div { display:flex; gap:6px }
.conditions div button:first-child { margin-right:auto }
@container (max-width:890px) {
  table { min-width:0 }
  small { display:inline }
  .vm-state { margin-left:0 }
  header > .action { margin-left:auto }
  .views { margin-left:auto }
  .count { margin-left:0 }
}
@container (max-width:600px) {
  .find { max-width:none; flex-basis:100% }
  .filters select { flex:1; min-width:86px }
}
@container (max-width:460px) {
  .vm-state { display:none }
  .views { flex:1 1 100% }
  .views .action { flex:1 }
}
</style>
