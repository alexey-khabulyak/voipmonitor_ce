<script setup lang="ts">
import { ChevronLeft, ChevronRight, CircleHelp, X } from '@lucide/vue'
import { directions } from '#shared/rtp'
import { endpointLabel, mapJournalLink, networkPage, type NetworkFilters, type NetworkLink, type NetworkMap } from '#shared/networkMap'

const { can, identity } = useAccess()
const { t, locale } = useUiLanguage()
const { zoneLabel, formatTime } = useTimeZone()
const connection = useState<string>('connection')
useHead(() => ({ title: t('Карта сети') + ' · VoIPmonitor' }))
const data = shallowRef<NetworkMap>()
const chartRange = shallowRef<Omit<NetworkFilters, 'ports'>>()
const busy = ref(false)
const error = ref('')
const ports = ref(false)
const protocol = ref<'SIP' | 'RTP'>('SIP')
const views = { manual: 'Редактор схем', flow: 'Связи', geo: 'География', list: 'Таблица' }
const view = ref<keyof typeof views>('flow')
const query = ref('')
const focused = ref<number>()
const active = shallowRef<NetworkLink>()
const help = ref(false)
const page = ref(1)
const diagramSize = ref(16)
const pageSize = computed(() => view.value === 'list' ? 50 : diagramSize.value)
const scroll = ref<HTMLElement>()
const fmt = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 }))
const display = (n: number | null) => n == null ? '—' : fmt.value.format(n)
const volume = (link: NetworkLink) => link.kind === 'SIP' ? link.calls : link.received
const label = (id: number) => endpointLabel(data.value!.nodes[id]!)
const byAddress = new Intl.Collator('en', { numeric: true })
const matches = computed(() => {
  const pattern = query.value.toLowerCase()
  if (!pattern || !data.value) return
  const indices = new Set<number>()
  data.value.nodes.forEach((node, id) => {
    if (endpointLabel(node).includes(pattern) || node.name?.toLowerCase().includes(pattern)) indices.add(id)
  })
  return indices
})
const filtered = computed(() => (data.value?.links ?? []).filter(link => {
  if (link.kind !== protocol.value) return false
  if (focused.value != null && link.from !== focused.value && link.to !== focused.value) return false
  return !matches.value || matches.value.has(link.from) || matches.value.has(link.to)
}).sort((a,b) => volume(b) - volume(a) || b.calls - a.calls ||
  byAddress.compare(label(a.from), label(b.from)) || byAddress.compare(label(a.to), label(b.to))))
const stats = computed(() => {
  const nodes = new Set<number>()
  const from = new Map<number, number>(), to = new Map<number, number>()
  let count = 0, streams = 0
  for (const link of filtered.value) {
    nodes.add(link.from)
    nodes.add(link.to)
    from.set(link.from, (from.get(link.from) ?? 0) + volume(link))
    to.set(link.to, (to.get(link.to) ?? 0) + volume(link))
    count += volume(link)
    if (link.kind === 'RTP') streams += link.streams
  }
  return { nodes: nodes.size, count, streams, from, to }
})
const pages = computed(() => Math.ceil(filtered.value.length / pageSize.value))
const rows = computed(() => filtered.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value))
const geo = computed(() => data.value && networkPage(data.value, rows.value))
const links = computed(() => can('calls') ? rows.value.map(row => mapJournalLink(data.value!, row)) : [])
watch([filtered, pageSize], () => { page.value = 1 })
watch([rows, view], () => {
  active.value = undefined
  if (scroll.value) scroll.value.scrollTop = 0
})
function focusNode(id: number) {
  focused.value = id === focused.value ? undefined : id
}
function reset() {
  ports.value = false
  protocol.value = 'SIP'
  query.value = ''
  focused.value = undefined
}

const controller = new AbortController()
async function apply(filters: Omit<NetworkFilters, 'ports'>) {
  chartRange.value = filters
  busy.value = true
  error.value = ''
  data.value = undefined
  focused.value = undefined
  connection.value = 'Подключение'
  try {
    data.value = await $fetch('/api/calls/network', {
      method: 'POST', body: { ...filters, ports: ports.value }, signal: controller.signal,
    })
    connection.value = 'БД на связи'
  } catch (e) {
    if (controller.signal.aborted) return
    const limit = (e as { statusCode?: number }).statusCode === 413
    connection.value = limit ? 'БД на связи' : 'БД недоступна'
    error.value = limit ? 'Слишком много связей. Выберите группировку по IP или сократите период.'
      : 'Не удалось построить карту сети. Повторите запрос.'
  } finally { busy.value = false }
}
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <section class="compact-ui vm-list network">
    <header class="vm-bar">
      <h1>{{ t('Карта сети') }}</h1>
      <span v-if="data" class="stamp">{{ formatTime(Date.parse(data.filters.from), true) }} – {{ formatTime(Date.parse(data.filters.to), true) }} {{ zoneLabel }}
        · {{ data.filters.ports ? t('IP и порт') : 'IP' }} {{ data.filters.number }} {{ data.filters.sip === 'all' ? '' : 'SIP ' + data.filters.sip + 'xx' }}</span>
      <button class="action help" :aria-expanded="help" @click="help = !help"><CircleHelp :size="14" />{{ t('Как читать') }}</button>
    </header>
    <CdrReportForm :busy="busy" @apply="apply" @reset="reset">
      <label>{{ t('Группировка') }}
        <select v-model="ports" class="control">
          <option :value="false">IP</option><option :value="true">{{ t('IP и порт') }}</option>
        </select>
      </label>
    </CdrReportForm>
    <div v-if="help" class="vm-bar guide">
      <p>{{ t('Слева отправители, справа получатели. Толщина линии отражает число CDR для SIP или принятых пакетов для RTP на текущей странице.') }}</p>
      <p>{{ t('Счётчики у узлов учитывают все страницы с текущими фильтрами.') }}</p>
      <p>{{ t('Нажмите на узел для отбора его связей, на число CDR в таблице для перехода к звонкам. Для точных алиасов выберите группировку по IP и порту.') }}</p>
      <p>{{ t('SIP соединяет стороны из CDR без промежуточных прокси. Один вызов может иметь несколько потоков и направлений RTP. Для потоков без направления ссылка на звонки недоступна.') }}</p>
    </div>
    <div class="vm-bar toolbar">
      <template v-if="view !== 'manual'">
      <div class="group">
        <button v-for="kind in ['SIP','RTP'] as const" :key="kind" class="action" :class="{ primary: kind === protocol }"
          :aria-pressed="kind === protocol" @click="protocol = kind">{{ kind }}</button>
      </div>
      </template>
      <div class="group">
        <button v-for="(name, key) of views" v-show="key!=='manual'" :key="key" class="action" :class="{ primary: key === view }"
          :aria-pressed="key === view" @click="view = key">{{ t(name) }}</button>
      </div>
      <template v-if="view !== 'manual'">
      <input v-model.trim="query" type="search" class="control search" maxlength="90" :placeholder="t('IP или алиас')" :aria-label="t('IP или алиас')">
      <button v-if="data && focused != null" class="action" @click="focused = undefined"><X :size="13" />{{ label(focused) }}</button>
      <div v-if="pages > 1 || (view !== 'list' && filtered.length > 8)" class="paging">
        <select v-if="view !== 'list'" v-model="diagramSize" class="control size" :aria-label="t('Связей на странице')" :title="t('Связей на странице')">
          <option v-for="size of [8,16,32]" :key="size" :value="size">{{ size }}</option>
        </select>
        <template v-if="pages > 1">
          <button class="action" :disabled="page === 1" :aria-label="t('Назад')" @click="page--"><ChevronLeft :size="14" /></button>
          {{ page }} / {{ pages }}
          <button class="action" :disabled="page === pages" :aria-label="t('Далее')" @click="page++"><ChevronRight :size="14" /></button>
        </template>
      </div>
      </template>
    </div>
    <template v-if="view !== 'manual'">
    <p v-if="error" class="vm-bar failed" role="alert">{{ t(error) }}</p>
    <div v-if="busy" class="vm-empty" role="status">{{ t('Загрузка…') }}</div>
    <template v-else-if="data">
      <div class="vm-bar totals">
        <span>{{ t('Узлы') }} <b>{{ display(stats.nodes) }}</b></span>
        <span>{{ t('Связи') }} <b>{{ display(filtered.length) }}</b></span>
        <span v-if="protocol === 'RTP'">{{ t('Потоки RTP') }} <b>{{ display(stats.streams) }}</b></span>
        <span>{{ protocol === 'RTP' ? t('Принято RTP') : 'CDR' }} <b>{{ display(stats.count) }}</b></span>
        <span v-if="data.missing[protocol]">{{ t('Без полных адресов за период') }} · {{ display(data.missing[protocol]) }}</span>
        <span v-if="filtered.length && view !== 'list'">{{ t('Показаны связи') }} {{ (page - 1) * pageSize + 1 }}–{{ (page - 1) * pageSize + rows.length }}</span>
      </div>
      <div v-if="!rows.length" class="vm-empty">{{ t('Связей по выбранным условиям нет') }}</div>
      <div v-else ref="scroll" class="vm-scroll">
        <template v-if="view === 'flow'">
          <div class="flow-labels"><span>{{ t('Источник') }}</span><span>{{ protocol === 'SIP' ? 'CDR' : t('Принято RTP') }} →</span><span>{{ t('Получатель') }}</span></div>
          <NetworkFlow :data="data" :rows="rows" :totals="stats" :active="active" @select="focusNode" @highlight="active = $event" />
        </template>
        <LazyNetworkGeo v-if="view === 'geo' && geo" :key="page" :data="geo" />
        <table :aria-label="t('Направления трафика')">
          <thead><tr>
            <th>{{ t('Источник') }}</th><th>{{ t('Получатель') }}</th>
            <th v-if="protocol === 'RTP'">{{ t('Направление') }}</th>
            <th>CDR</th>
            <template v-if="protocol === 'SIP'"><th>{{ t('Отвечено') }}</th><th>{{ t('Разговор, мин') }}</th></template>
            <template v-else><th>{{ t('Потоки RTP') }}</th><th>{{ t('Принято') }}</th><th>{{ t('Потеряно') }}</th></template>
          </tr></thead>
          <tbody>
            <tr v-for="(row, i) of rows" :key="i" :class="{ selected: active === row }" @mouseenter="active = row" @mouseleave="active = undefined"
              @focusin="active = row" @focusout="active = undefined">
              <td v-for="end of ['from','to'] as const" :key="end" :data-label="end === 'from' ? t('Источник') : t('Получатель')">
                <button class="endpoint" :title="[data.nodes[row[end]]!.name, label(row[end])].filter(Boolean).join(' · ')" @click="focusNode(row[end])">
                  <b v-if="data.nodes[row[end]]!.name" :style="{ borderColor: data.nodes[row[end]]!.color }">{{ data.nodes[row[end]]!.name }}</b>
                  {{ label(row[end]) }}
                </button>
              </td>
              <td v-if="row.kind === 'RTP'" :data-label="t('Направление')">{{ row.side ? directions[row.side] : '—' }}</td>
              <td data-label="CDR">
                <a v-if="links[i]" :href="links[i]" target="_blank" rel="noopener" :title="t('Открыть CDR в новой вкладке')">{{ display(row.calls) }} ↗</a>
                <span v-else>{{ display(row.calls) }}</span>
              </td>
              <template v-if="row.kind === 'SIP'">
                <td :data-label="t('Отвечено')">{{ display(row.answered) }}</td>
                <td :data-label="t('Разговор, мин')">{{ display(row.seconds / 60) }}</td>
              </template>
              <template v-else>
                <td :data-label="t('Потоки RTP')">{{ display(row.streams) }}</td>
                <td :data-label="t('Принято')">{{ display(row.received) }}</td>
                <td :data-label="t('Потеряно')">{{ display(row.lost) }}</td>
              </template>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
    </template>
  </section>
</template>

<style scoped>
.network { overflow: auto }
.network .vm-scroll { min-height: 165px }
.network .control { width: auto }
.network .failed { color: #b82f43 }
.network label, .group, .paging { display: flex; align-items: center; gap: 5px; font-size: 12px }
.help, .paging { margin-left: auto }
.guide p { width: 100% }
.stamp { overflow-wrap: anywhere }
.totals b { color: #18395b; margin-left: 3px }
.totals { background: var(--ui-toolbar) }
.flow-labels { display: flex; justify-content: space-between; padding: 6px 12px 0; color: var(--ui-muted); font-weight: 600 }
.network :is(th,td) { text-align: right }
.network :is(th,td):nth-child(-n+2) { text-align: left; width: 25% }
.endpoint { display: flex; gap: 5px; text-align: left; align-items: center; max-width: 100% }
.endpoint b { border-left: 3px solid; padding-left: 5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis }
a { color: #155ba8; font-weight: 600 }
a:hover, .endpoint:hover { text-decoration: underline }
.selected { background: #eaf3ff }
@container (min-width: 891px) and (max-width: 1050px) {
  .network :is(th,td) { padding-inline: 4px }
  .network :is(th,td):nth-child(-n+2) { width: 22% }
}
@container (max-width: 890px) {
  .network :is(th,td):nth-child(-n+2) { width: auto }
  .network tbody tr { grid-template-columns: repeat(auto-fit,minmax(136px,1fr)) }
  .network td[data-label] { grid-template-columns: auto 1fr; min-width: 0 }
  .network td:nth-child(n+3) { grid-column: auto }
  .network td:nth-child(-n+2) { grid-template-columns: 90px minmax(0,1fr) }
  .endpoint { flex-wrap: wrap; gap: 1px 5px; min-width: 0 }
  .network .search { flex: 1; min-width: 125px }
  .stamp { order: 1; flex-basis: 100% }
}
</style>
