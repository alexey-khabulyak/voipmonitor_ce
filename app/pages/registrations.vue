<script setup lang="ts">
import { registrationFields, registrationStates, type RegistrationConditions, type RegistrationSort, type RegistrationView as View } from '#shared/registrations'
import { registrationLabel, registrationSensor, type RegistrationRow } from '~/utils/registration'
import { SlidersHorizontal, ArrowDown, ArrowUp, X, RadioTower, History, CircleAlert, RefreshCw, Search, ListFilter, ChevronLeft, ChevronRight } from '@lucide/vue'

const { t } = useUiLanguage()
const { identity } = useAccess()
const masked = !!identity.value?.numberMask
provideIpAliases()
useHead(() => ({ title: t('SIP-регистрации · VoIPmonitor') }))

const { formatTime, formatSensorTime, zoneLabel, zone } = useTimeZone()
const views = {
  active: { name: 'Активные', icon: RadioTower, empty: 'Нет активных регистраций',
    hint: 'Здесь появятся устройства, регистрацию которых подтвердил SIP-сервер.' },
  history: { name: 'История', icon: History, empty: 'Событий регистрации не найдено',
    hint: 'Здесь появятся регистрации, снятия с регистрации и истечения срока действия.' },
  failed: { name: 'Ошибки', icon: CircleAlert, empty: 'Неудачных регистраций не найдено',
    hint: 'Повторные попытки одного устройства могут объединяться в одну строку.' }
}
const filters = reactive({ search: '', hours: 24 })
const route = useRoute()
const routeView = computed<View>(() => route.query.view === 'history' || route.query.view === 'failed'
  ? route.query.view : 'active')
type Query = RegistrationConditions & {
  view: View, page: number, search: string, sort: RegistrationSort, dir: 'asc' | 'desc'
  from?: string, to?: string, hours?: number
}
const query = ref<Query>({ view: routeView.value, page: 1, search: '', sort: 'time', dir: 'desc' })
const { from, to, periodError, selectedPeriod } = useJournalPeriod(filters, zone)
const conditions = ref<RegistrationConditions>({})
const editing = ref(false)
const selected = shallowRef<RegistrationRow>()
const conditionCount = computed(() => Object.keys(conditions.value).length)
const form = ref<HTMLFormElement>()
watch(routeView, nextView => {
  editing.value = false
  selected.value = undefined
  const { state, minAttempts, ...common } = conditions.value
  conditions.value = common
  const period = nextView === 'active' ? {} : selectedPeriod()
  if (!period) filters.hours = 24
  query.value = { ...common, ...period, search: filters.search, view: nextView, sort:'time', dir:'desc', page:1 }
})
const { data, status, refresh, error } = useFetch('/api/registrations', { query, lazy: true })
const view = computed(() => query.value.view)
const current = computed(() => views[view.value])
const { result: latest, stale, busy, autoRefresh, subscribed } = useJournal({ data, error, status, refresh }, () => query.value,
  () => editing.value || !!selected.value || query.value.page !== 1,
  { channel:'registrations.active', enabled: () => view.value === 'active',
    revision: page => 'revision' in page ? page.revision : undefined })
const result = computed(() => latest.value?.view === view.value ? latest.value : null)
// The remaining lifetime comes from the server. Advance it by elapsed local
// time only while this tab is actively following the first page.
const elapsed = ref(0)
let received = 0
watch(result, () => { received = Date.now(); elapsed.value = 0 }, { immediate:true })
watch(subscribed, (enabled, _, cleanup) => {
  if (!enabled) return
  const tick = () => { elapsed.value = Math.max(0, Math.floor((Date.now() - received) / 1000)) }
  tick()
  const timer = setInterval(tick, 1000)
  cleanup(() => clearInterval(timer))
})
const pages = computed(() => Math.max(1, Math.ceil((result.value?.total ?? 0) / (result.value?.size ?? 25))))
// A shrinking result set can leave the list past its last page.
watch(result, res => { if (res && query.value.page > pages.value) query.value = { ...query.value, page: pages.value } })
const connection = useState<string>('connection')
watchEffect(() => {
  const sensor = view.value === 'active'
  connection.value = error.value ? (sensor ? 'Сенсор недоступен' : 'БД недоступна')
    : result.value ? (sensor ? 'Сенсор на связи' : 'БД на связи') : 'Подключение'
})
function switchView(nextView: View) {
  if (nextView === view.value) return
  return navigateTo({ path:'/registrations', query: nextView === 'active' ? {} : { view:nextView } })
}
function apply(extra = conditions.value) {
  const period = view.value === 'active' ? {} : selectedPeriod()
  if (!period) return
  conditions.value = extra
  editing.value = false
  const { sort, dir } = query.value
  const next = { ...extra, ...period, search: filters.search, view: view.value, sort, dir, page: 1 }
  if (JSON.stringify(next) === JSON.stringify(query.value)) refresh()
  else query.value = next
}
function openFilters() {
  if (form.value?.reportValidity() && (view.value === 'active' || selectedPeriod())) editing.value = true
}
function reset() {
  Object.assign(filters, { search: '', hours: 24 })
  from.value = to.value = periodError.value = ''
  conditions.value = {}
  query.value = { view:view.value, search:'', sort:'time', dir:'desc', page:1 }
}
function sortBy(sort: RegistrationSort) {
  const dir = query.value.sort === sort && query.value.dir === 'asc' ? 'desc' : 'asc'
  query.value = { ...query.value, sort, dir, page:1 }
}
function chooseSort(event: Event) {
  sortBy((event.target as HTMLSelectElement).value as RegistrationSort)
}
const filtered = computed(() => !!query.value.search || !!conditionCount.value || !!query.value.from)
const list = ref<HTMLElement>()
watch(query, () => list.value?.scrollTo(0, 0), { deep: true })
const timeTitle = computed(() => view.value === 'active' ? t('Обновление') : t('Время'))
const valueTitle = computed(() => view.value === 'active' ? t('Остаток / срок, с')
  : view.value === 'failed' ? t('Попытки') : t('Срок, с'))
const valueHint = computed(() => view.value === 'active'
  ? t('Оставшееся время и полный срок регистрации в секундах.')
  : view.value === 'failed' ? t('Сенсор объединяет повторные отказы. Счётчик обновляется с задержкой.')
  : t('Журнал содержит изменения и периодические снимки состояния. Не каждое продление создаёт отдельную запись.'))
const columns = computed<{ key: RegistrationSort, title: string }[]>(() => [
  { key:'time', title:timeTitle.value }, { key:'subscriber', title:t('Абонент') },
  { key:'source', title:t('Источник') }, { key:'registrar', title:t('Регистратор') },
  { key:'state', title:t('Статус') }, { key:'value', title:valueTitle.value },
  ...(masked ? [] : [{ key:'agent' as const, title:'User-Agent' }]), { key:'sensor', title:t('Сенсор') },
])
const sortable = computed(() => columns.value.filter(col => !masked || col.key !== 'subscriber'))
const chips = computed(() => Object.entries(conditions.value).map(([field, value]) => {
  const label = field === 'state' ? 'Статус' : field === 'sensorId' ? 'Сенсор' : field === 'minAttempts'
    ? 'Минимум попыток' : registrationFields[field as keyof typeof registrationFields]
  const states: Record<string, string> = registrationStates[view.value]
  return { field, label: t(label), text: field === 'state' ? t(states[value] || value) : value }
}))
function remove(field: string) {
  const extra = { ...conditions.value }
  delete extra[field as keyof RegistrationConditions]
  apply(extra)
}
const rows = computed(() => result.value?.rows.map(row => {
  const name = (row.number || row.username || '—') + (row.domain ? '@' + row.domain : '')
  const login = row.number && row.username && row.username !== row.number ? ' · ' + row.username : ''
  const remaining = row.remaining == null ? null : Math.max(0, row.remaining - elapsed.value)
  const pending = view.value === 'active' && remaining === 0
  const stateLabel = registrationLabel({ state:row.state, remaining }, view.value)
  const value = view.value === 'active' ? (remaining ?? '—') + ' / ' + (row.expires ?? '—')
    : (view.value === 'failed' ? row.counter : row.expires) ?? '—'
  const hint = view.value === 'active' && row.expiresAt != null
    ? t('Срок до') + ' ' + formatTime(row.expiresAt, true) + ' ' + zoneLabel.value : valueHint.value
  const sensorName = registrationSensor(row)
  return { ...row, remaining, sensorName, name, login, timestamp: formatSensorTime(row.time, true), pending, stateLabel, value, hint }
}) ?? [])
function openRow(row: RegistrationRow) {
  if (!window.getSelection()?.toString()) selected.value = row
}
</script>

<template>
  <main class="compact-ui vm-list registrations" :class="{ masked }">
    <header class="vm-bar">
      <h1>{{ t('SIP-регистрации') }}</h1>
      <div class="tabs">
        <button v-for="(item, key) in views" :key="key" :aria-pressed="view === key" @click="switchView(key)">
          <component :is="item.icon" :size="14" />{{ t(item.name) }}
        </button>
      </div>
      <span class="count">{{ t('Найдено') }} <b>{{ result?.total ?? '—' }}</b></span>
      <span class="origin">{{ view === 'active' ? t('Данные сенсора') : t('Журнал событий') }}</span>
      <span v-if="result" class="updated" :class="{ failed: stale }"
            :title="stale ? t('Не удалось обновить. Показаны последние полученные данные.') : zoneLabel">{{ t('Обновлено в') }} {{ formatTime(result.updated) }} {{ zoneLabel }}</span>
      <label class="auto" :title="query.page === 1 ? t(view === 'active' ? 'Обновление при изменениях через WebSocket' : 'Автообновление каждые 5 секунд') : t('Автообновление работает только на первой странице')">
        <input v-model="autoRefresh" type="checkbox" class="accent-blue-600">
        {{ query.page === 1 ? t(view === 'active' ? 'Автообновление' : 'Авто · 5 с') : t('Авто · пауза') }}
      </label>
      <button class="action refresh" :aria-label="t('Обновить')" :title="t('Обновить')" :disabled="busy" @click="refresh()">
        <RefreshCw :size="14" :class="{ 'animate-spin': busy }" />
      </button>
    </header>
    <form id="reg-filter" ref="form" class="vm-bar filters" @submit.prevent="apply()">
      <div class="criteria">
        <span v-if="masked" class="mask-hint" :title="t('Поиск и сортировка по номерам и скрытым полям отключены.')">{{ t('Номера скрыты') }}</span>
        <label v-else class="find">
          <Search :size="14" />
          <input v-model.trim="filters.search" class="control" type="search" maxlength="100"
                 :aria-label="t('Поиск по регистрациям')" :title="t('Абонент, домен, IP или устройство')"
                 :placeholder="t('Поиск по регистрациям')">
        </label>
        <select v-if="view !== 'active'" v-model="filters.hours" class="control" :aria-label="t('Период')">
          <option :value="1">{{ t('Последний час') }}</option>
          <option :value="24">{{ t('За 24 часа') }}</option>
          <option :value="168">{{ t('За 7 дней') }}</option>
          <option :value="720">{{ t('За 30 дней') }}</option>
          <option :value="0">{{ t('Интервал…') }}</option>
        </select>
      </div>
      <button type="button" class="action more" :class="{ selected:conditionCount }" @click="openFilters">
        <SlidersHorizontal :size="14" />{{ t('Фильтры') }}<span v-if="conditionCount">{{ conditionCount }}</span>
      </button>
      <button class="action primary" :disabled="busy"><ListFilter :size="14" /> {{ t('Применить') }}</button>
      <button type="button" class="action clear" @click="reset">{{ t('Сбросить') }}</button>
      <span v-if="view !== 'active'" class="context" :title="valueHint">
        {{ view === 'history' ? t('Включая периодические снимки состояния') : t('Повторные отказы учитываются с задержкой') }}
      </span>
      <div v-if="pages > 1 || query.page > 1" class="pager">
        <button type="button" class="action" :aria-label="t('Назад')" :disabled="busy || query.page <= 1" @click="query.page--"><ChevronLeft :size="15" /></button>
        {{ query.page }} {{ t('из') }} {{ pages }}
        <button type="button" class="action" :aria-label="t('Далее')" :disabled="busy || query.page >= pages" @click="query.page++"><ChevronRight :size="15" /></button>
      </div>
    </form>
    <div v-if="view !== 'active' && !filters.hours" class="vm-bar interval" @input="periodError = ''">
      <label>{{ t('С') }} <input v-model="from" form="reg-filter" required class="control" type="datetime-local" step="1" :aria-label="t('С')"></label>
      <label>{{ t('До') }} <input v-model="to" form="reg-filter" required class="control" type="datetime-local" step="1" :aria-label="t('До')"></label>
      <span>{{ zoneLabel }} {{ t('· конец не включён') }}</span>
      <span v-if="periodError" class="failed" role="alert">{{ t(periodError) }}</span>
    </div>
    <div v-if="chips.length" class="vm-bar chips">
      <button v-for="chip in chips" :key="chip.field" type="button" class="action"
              :title="chip.label + ' · ' + chip.text" :aria-label="t('Убрать условие') + ' · ' + chip.label" @click="remove(chip.field)">
        <span>{{ chip.label }} · {{ chip.text }}</span><X :size="12" />
      </button>
    </div>
    <div class="vm-bar mobile-sort">
      <label>{{ t('Сортировка') }}
        <select class="control" :value="query.sort" @change="chooseSort">
          <option v-for="col in sortable" :key="col.key" :value="col.key">{{ col.title }}</option>
        </select>
      </label>
      <button class="action" :aria-label="query.dir === 'asc' ? t('По убыванию') : t('По возрастанию')" @click="sortBy(query.sort)">
        <ArrowDown v-if="query.dir === 'desc'" :size="14" /><ArrowUp v-else :size="14" />
      </button>
    </div>
    <LazyRegistrationFilters v-if="editing" :view="view" :sensors="result?.sensors ?? []" :conditions="conditions"
                             @apply="apply" @close="editing = false" />
    <p v-if="result?.unavailable?.length" class="vm-bar warning" role="status">
      {{ t('Данные неполные. Нет связи с') }} {{ result.unavailable.join(', ') }}.
    </p>
    <div ref="list" class="vm-scroll" :aria-busy="busy">
      <table :aria-label="t(current.name)">
        <thead><tr>
          <th v-for="col in columns" :key="col.key" :class="[col.key, { active:view === 'active', history:view === 'history' }]"
              :aria-sort="col.key !== query.sort ? undefined : query.dir === 'asc' ? 'ascending' : 'descending'">
            <span v-if="masked && col.key === 'subscriber'">{{ col.title }}</span>
            <button v-else type="button" class="sort" :title="col.key === 'value' ? valueHint : col.title"
                    :aria-label="t('Сортировать ·') + ' ' + col.title" @click="sortBy(col.key)">
              <span>{{ col.title }}</span>
              <template v-if="col.key === query.sort">
                <ArrowDown v-if="query.dir === 'desc'" :size="12" /><ArrowUp v-else :size="12" />
              </template>
            </button>
          </th>
        </tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id + ':' + row.time" :class="{ chosen:selected === row }" @click="openRow(row)">
            <td :data-label="timeTitle" :title="row.timestamp + ' ' + zoneLabel">{{ row.timestamp }}</td>
            <td class="vm-name" :title="row.name + row.login">
              <button type="button" class="open-registration" :aria-label="t('Детали регистрации') + ' · ' + row.name"
                      @click.stop="selected = row">
                <strong>{{ row.name }}</strong><span>{{ row.login }}</span>
              </button>
            </td>
            <td :data-label="t('Источник')"><HostAddress :address="row.source" compact /></td>
            <td :data-label="t('Регистратор')"><HostAddress :address="row.registrar" compact /></td>
            <td class="vm-status" :title="row.pending ? t('Срок прошёл. Сенсор ещё не подтвердил истечение регистрации.') : row.hint">
              <span class="vm-state" :class="{ online: !row.pending && [1,3].includes(row.state),
                waiting: row.pending, offline: [2,4].includes(row.state) }">
                {{ t(row.stateLabel) }}
              </span>
            </td>
            <td class="value" :data-label="valueTitle" :title="row.hint">{{ row.value }}</td>
            <td v-if="!masked" data-label="User-Agent" :title="row.agent">{{ row.agent || '—' }}</td>
            <td :data-label="t('Сенсор')" :title="row.sensorName">{{ row.sensorName }}</td>
          </tr>
        </tbody>
      </table>
      <div v-if="!rows.length" class="vm-empty" role="status">
        <RefreshCw v-if="busy" class="animate-spin" :size="20" />
        <CircleAlert v-else-if="error" class="failed" :size="20" />
        <Search v-else-if="filtered" :size="20" />
        <component :is="current.icon" v-else :size="20" />
        <h2>{{ busy ? t('Загрузка регистраций') : error ? t(connection) :
          filtered ? t('Совпадений не найдено') : t(current.empty) }}</h2>
        <p v-if="!busy">{{ error ? t('Не удалось получить данные. Повторите запрос.') :
          filtered ? t('Измените запрос или сбросьте фильтры.') : t(current.hint) }}</p>
      </div>
    </div>
    <LazyRegistrationDetails v-if="selected" :row="selected" :view="view" @close="selected = undefined" />
  </main>
</template>

<style scoped>
.tabs, .tabs button, .pager, .auto { display: flex; align-items: center; gap: 5px }
.tabs { gap: 0; margin-block: -4px; align-self: stretch }
.tabs button { padding: 2px 9px 0; border-bottom: 2px solid transparent; font-weight: 550 }
.tabs button:hover { background: #e6eefb }
.tabs button[aria-pressed=true] { border-color: #215cd9; color: #174fbc }
.tabs button:focus-visible { outline-offset: -3px }
.count b, strong { color: #17243b; font-weight: 600 }
.origin, .updated { max-width: 22%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis }
.auto { margin-left: auto; font-size: 12px; cursor: pointer }
.filters { gap: 5px }
.mask-hint { align-self: center; color: var(--ui-muted); font-size: 12px }
.masked .criteria { flex: 0 0 auto; align-items: center }
.masked .criteria:has(select) { gap: 10px }
.criteria { display: flex; gap: 5px; flex: 1 1 275px; max-width: 380px }
.criteria:has(select) { max-width: 510px }
.find { position: relative; flex: 1; min-width: 0 }
.find svg { position: absolute; top: 50%; left: 8px; transform: translateY(-50%); color: var(--ui-muted) }
.find input { padding-left: 27px }
select.control { width: auto }
.pager { margin-left: auto; gap: 7px }
.pager button, .refresh { width: 28px; padding: 0 }
.vm-bar.warning { background: #fff8e6; color: #884609; overflow-wrap: anywhere }
.more.selected, .chips .action { background:#e8f1ff; color:#164eac; border-color:#c4d7f0 }
.chips { max-height:90px; overflow:auto }
.chips button { max-width:min(100%,290px); height:23px }
.chips span, .sort span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.sort { display:flex; gap:3px; align-items:center; width:100%; min-height:21px; text-align:left }
.sort svg, .chips svg { flex-shrink:0 }
.sort:hover, th[aria-sort] .sort { color:#1658b6 }
.sort:focus-visible { outline-offset:-1px }
.value .sort { justify-content:flex-end }
.vm-list .mobile-sort { display:none }
.mobile-sort label, .interval label { display:flex; align-items:center; gap:6px; min-width:0 }
.interval input { width:222px; min-width:0 }
.mobile-sort label { flex:1 }
.mobile-sort select { flex:1; max-width:240px }
.time { width:158px }
@container (max-width: 1140px) { .context { display:none } }
.state { width: 94px }
.state.history { width: 153px }
.state.active { width: 122px }
.vm-state.waiting { color: #965900 }
.context { flex: 1 1 100px; color: var(--ui-muted); font-size: 11px; white-space: normal; margin-inline-start: 4px }
.sensor { width: 11% }
.vm-name span { color: var(--ui-muted) }
.vm-list tbody tr { cursor:pointer }
.vm-list tbody tr:is(:hover, .chosen) { background:#e9f2ff }
.open-registration { display:block; text-align:left; width:100%; overflow:hidden; text-overflow:ellipsis; white-space:inherit }
.open-registration strong { color:#1551ac }
.open-registration:hover strong { text-decoration:underline }
.open-registration:focus-visible { outline-offset:-2px }
@container (min-width: 891px) {
  .value { width: 93px; text-align: right }
  .value.active { width: 133px }
}
@container (max-width: 1010px) {
  .origin { display: none }
}
@container (max-width: 890px) {
  .vm-list .mobile-sort { display:flex }
  .mobile-sort button { width:34px; padding:0 }
  .vm-list .chips { max-height:76px; gap:5px }
  .chips button { height:30px }
  .sort { visibility:hidden }
  .updated { display: none }
  .tabs { margin-block: 0 }
  .tabs button { min-height: 34px }
  .pager button, .refresh { width: 34px }
}
@container (max-width: 720px) {
  .tabs { order: 2; width: 100% }
  .tabs button { flex: 1; justify-content: center; padding-inline: 3px }
  .criteria, .criteria:has(select) { max-width: none }
}
@container (max-width: 535px) {
  .interval label { width:100%; justify-content:space-between }
  .interval input { max-width:calc(100% - 34px) }
  .filters .more svg { display:none }
  .filters .more, .filters .primary, .filters .clear { flex:1 1 auto; justify-content:center }
  header.vm-bar { display: grid; grid-template-columns: minmax(0, 1fr) auto auto }
  .count { grid-area: 2 / 1 }
  .updated { display: block; grid-area: 2 / 1 / 3 / 4; max-width: 67%; justify-self: end }
  .tabs { grid-area: 3 / 1 / 4 / 4 }
  .criteria { flex-basis: 100% }
  .filters select { padding-inline: 3px }
  .filters button { padding-inline: 5px }
  .filters .primary svg { display: none }
}
@media (max-height:640px) {
  .registrations { overflow-y:auto }
  .registrations > .vm-bar { flex-shrink:0 }
  .registrations > .vm-scroll { min-height:180px }
}
</style>
