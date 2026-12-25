<script setup lang="ts">
import { auditConditions } from '#shared/nativeAuditFilter'
import { maskedSortAllowed } from '#shared/cdrMask'
const { identity, can, visit } = useAccess()
const canExportCsv = can('calls')
const simple = !!identity.value?.nativeActions?.simpleCdr
const hasRecordingActions = simple && (can('play') || can('wav'))
const recording = shallowRef<CallRecord>()
const masked = !!identity.value?.numberMask
const sortable = (key: CdrField) => !masked || maskedSortAllowed(key)
import { summaryValue, type Dimension } from '#shared/cdrSummary'
import { callFragment, journalCutoff, type JournalPeriod } from '#shared/cdrLinks'
import { nativeCdrStart } from '#shared/nativeCdrPeriod'
import { buildPrefixLookup, type PrefixList } from '#shared/phonePrefixes'
import { directoryKeys } from '#shared/directories'
import { Headphones, Trash2, ChartColumn, StickyNote, Ticket, FolderDown, Download, RefreshCw, ChevronRight, ChevronLeft, PhoneOff, PhoneIncoming,
  Clock3, LockKeyhole, Search, Database, ListFilter, RotateCcw, ArrowDown, ArrowUp, Columns3, SlidersHorizontal, Bookmark, X } from '@lucide/vue'
import { directionLabels, pageSizes, type CdrField } from '#shared/cdr'
import type { CdrTemplate, TemplateValues } from '#shared/cdrTemplates'
import type { CdrSearch } from '#shared/cdrSearch'
import type { CallRecord } from '~/utils/cdr'

const { t, decimal } = useUiLanguage()
const { groupLabel, load:loadDirectoryOptions } = useDirectoryOptions()
onMounted(loadDirectoryOptions)
provideCdrAliases()
const prefixes = shallowRef<PrefixList>()
const lookup = computed(() => buildPrefixLookup(prefixes.value?.rows ?? []))
onMounted(async () => {
  if (!visit('/prefixes')) return
  try { prefixes.value = await $fetch('/api/directories/prefixes',{retry:0}) }
  catch { prefixes.value = undefined } // Missing optional labels must not block the journal.
})
function prefixName(row:CallRecord,side:'caller'|'called') {
  return lookup.value(row[side],side==='caller' ? row.callerDomain : row.calledDomain)?.name
}
definePageMeta({ alias: '/' })
useHead(() => ({ title: t('Журнал звонков · VoIPmonitor') }))

const { zone, zoneLabel, formatTime, formatSensorTime } = useTimeZone()
const settingsKey = 'voipmonitor.cdr.columns' + (masked ? '.masked' : '')
const initialColumns = () => cdrColumnsFor(identity.value)
const configuring = ref(false)
const columns = usePersonalColumns('cdrColumns',settingsKey,initialColumns)
const displayed = computed(() => columns.value.filter(c => c.visible))
const custom = computed(() => columnSettings(columns.value) !== columnSettings(initialColumns()))
const layout = computed(() => custom.value ? columnLayout(displayed.value) : undefined)

const defaults = { number: '', hours: 24, sip: 'all' }
const form = ref<HTMLFormElement>()
const searching = ref(false)
const advanced = ref<CdrSearch>({})
const activeKeys = computed(() => Object.keys(advanced.value) as (keyof CdrSearch)[])
const filters = reactive({ ...defaults })
const { from, to, periodError, selectedPeriod: fixedPeriod } = useJournalPeriod(filters, zone)
const nativePeriod = identity.value?.provider === 'voipmonitor' ? identity.value.cdrPeriod : undefined
function defaultStart() {
  if (!nativePeriod) return
  try { return nativeCdrStart(nativePeriod,zone.value) }
  catch (error) { periodError.value = (error as Error).message }
}
function defaultPeriod():JournalPeriod {
  const start = defaultStart()
  filters.hours = start ? 0 : defaults.hours
  from.value = start ? wallTime(Date.parse(start),zone.value) : ''
  to.value = ''
  return start ? {from:start} : {hours:defaults.hours}
}
function selectedPeriod():JournalPeriod|undefined {
  if (filters.hours || to.value || !openEndAllowed.value) return fixedPeriod()
  periodError.value = ''
  try {
    const start = utcInstant(from.value,zone.value)
    if (Date.parse(start)>Date.now()) throw new Error('Конец интервала должен быть позже начала.')
    return {from:start}
  } catch (error) { periodError.value = (error as Error).message }
}

const chartOpen = ref(false)
const summaries = ref(false)
const grid = ref<HTMLElement>()
const wide = ref(false)
watch([summaries, grid], ([open, el], _, onCleanup) => {
  if (!open || !el) return
  const resize = () => { wide.value = el.clientWidth >= 1000 }
  resize()
  const observer = new ResizeObserver(resize)
  observer.observe(el)
  onCleanup(() => observer.disconnect())
})
const filesOpen = ref(false)
const exporting = ref(false)
const exportFields = ref<CdrField[]>([])
const templatesOpen = ref(false)
const candidate = ref<TemplateValues>()
const { query, combined, selected, visible, pending, notice, omitted, viewHash, openCall, closeCall, clearNotice, amendQuery } =
  useCdrLinks(state => {
    const { hours, from: start, to: end, timeField, sip, number, page, size, dir, sort, ...extra } = state
    filesOpen.value = exporting.value = searching.value = templatesOpen.value = configuring.value = false
    periodError.value = ''
    Object.assign(filters, { number, sip, hours: hours ?? 0 })
    from.value = start ? wallTime(Date.parse(start), zone.value) : ''
    to.value = end ? wallTime(Date.parse(end), zone.value) : ''
    advanced.value = extra
  }, nativePeriod ? defaultStart : undefined)
const openEndAllowed = computed(() => !query.value.timeField && (!!nativePeriod || !!query.value.from && !query.value.to))
const hiddenSort = computed(() => columns.value.find(c => !c.visible && c.key === query.value.sort))
// Keep dialled digits out of URLs and reverse proxy access logs.
const request = computed(() => {
  const { dtmfSequence, ...params } = query.value
  const headers: Record<string, string> = {}
  if (displayed.value.some(c=>c.key==='direction')) headers['x-cdr-direction']='1'
  if (dtmfSequence) headers['x-cdr-dtmf'] = dtmfSequence
  return { headers, params, groups: combined.value.map(t => t.values) }
})
// Only a page transition may reuse a previous total. Refreshes, retries and
// changed filters always start a new window, including an open-ended range.
let previousPage:{key:string,page:number,totalsKey:string,cutoff?:string,until:number}|undefined
// Lazy: the page opens at once and shows its own loading state instead of holding the previous page.
const { data, status, refresh, error } = useAsyncData('cdr-journal', async (_, { signal }) => {
  const { params, groups } = request.value
  const headers={...request.value.headers}
  const key=JSON.stringify([{...params,page:undefined},headers,groups])
  const now=Date.now()
  // The live first page must reopen its upper time bound after navigation.
  const liveFirst=params.page===1 && params.from && !params.to
  const reuse=!liveFirst && previousPage?.key===key && previousPage.page!==params.page && now<previousPage.until
    ? previousPage : undefined
  previousPage=undefined
  if(reuse) headers['x-cdr-totals']=reuse.totalsKey
  const cutoff=groups.length ? undefined : reuse?.cutoff ?? journalCutoff(params,now)
  const { hours, from, to, ...common } = params
  const page = groups.length
    ? await $fetch('/api/calls', { method:'POST', body:{filters:common,groups}, headers, signal, retry:0 })
    : await $fetch('/api/calls', { query:cutoff ? {...params,to:cutoff} : params, headers, signal, retry:0 })
  if(!signal.aborted) previousPage={key,page:params.page,totalsKey:page.totalsKey,cutoff,
    until:reuse?.until ?? now+30_000}
  return { ...page, cutoff }
}, { watch: [request], lazy: true })
function filterLabel(key: keyof CdrSearch) {
  const name = groupLabel(key,advanced.value[key]!)
  if (name) return t(searchLabels[key]) + ' · ' + name
  if (key === 'onlyConnected' || key === 'onlyCdrWithRtp') return t(searchLabels[key])
  if (key === 'rtpA' || key === 'rtpB') return t(searchLabels[key]) + (advanced.value[key] === 'absent' ? ' · ' + t('Нет') : ' · ' + t('Есть'))
  return t(searchLabels[key]) + ' · ' + (key === 'dtmfSequence' ? '••••' : summaryValue(key, advanced.value[key]!, t))
}
function drillDown(key: Dimension, value: string) {
  advanced.value = { ...advanced.value, [key]: value }
  query.value = { ...query.value, [key]: value, page: 1 }
}
const tooLarge=computed(()=>error.value?.statusCode===413)
const { result:lastResult, stale, busy, autoRefresh } = useJournal({ data, error, status, refresh }, () => request.value,
  () => tooLarge.value || filesOpen.value || exporting.value || visible.value || pending.value || configuring.value || searching.value || templatesOpen.value || query.value.page !== 1,
  { channel:'cdr.history', enabled: () => true, revision: page => page.revision, refreshIn: page => page.refreshIn })
const headerError = computed(() => error.value?.statusCode === 422 || (error.value?.statusCode === 403 &&
  [request.value.params,...request.value.groups].some(f => f.headerRule)))
const groupError = computed(() => error.value?.statusCode === 409 || (error.value?.statusCode === 403 &&
  [request.value.params,...request.value.groups].some(f => f.callDirection || ('sort' in f && f.sort==='direction') || directoryKeys.some(key => f[key]))))
const periodLimitError = computed(() => {
  const failure=error.value as {statusMessage?:string,data?:{statusMessage?:string}}|null
  return tooLarge.value && (failure?.data?.statusMessage ?? failure?.statusMessage)==='Time period filter supports up to 366 days'
})
const result = computed(() => periodLimitError.value || groupError.value || headerError.value ? null : lastResult.value)
const snapshotQuery = computed(() => query.value.from && !query.value.to && result.value?.cutoff
  ? {...query.value,to:result.value.cutoff} : query.value)
const pages = computed(() => Math.max(1, Math.ceil((result.value?.total || 0) / (result.value?.size || 25))))
// A link or a shrinking result set can point past the last page. An open card keeps its address.
watch([result, visible, pending], ([res, open, opening]) => {
  if (res && !open && !opening && query.value.page > pages.value) amendQuery({ ...query.value, page: pages.value })
})
const connection = useState<string>('connection')
watchEffect(() => { connection.value = periodLimitError.value ? 'Слишком большой период' : tooLarge.value ? 'Превышено время запроса' : headerError.value ? 'Заголовок недоступен' : groupError.value ? 'Группа недоступна' : error.value ? 'БД недоступна' : result.value ? 'БД на связи' : 'Подключение' })
const pageRows = computed(() => result.value?.rows ?? [])
const noted = ref(new Set<string>())
const ticketed = ref(new Set<string>())
watch(result, res => { ticketed.value = new Set(res?.ticketKeys ?? []) }, { immediate: true })
function markTickets(key: string, present: boolean) {
  if (present) ticketed.value.add(key)
  else ticketed.value.delete(key)
}
watch(result, res => { noted.value = new Set(res?.notedKeys ?? []) }, { immediate: true })
function markNotes(key: string, present: boolean) {
  if (present) noted.value.add(key)
  else noted.value.delete(key)
}
const { chosen, checked, allChecked, mixed, toggle, togglePage, clearSelection } = useCdrSelection(pageRows)
const chosenKeys = computed(() => Array.from(chosen.values(), ({ ID, calldate }) => ({ ID, calldate })))
const deleting=ref(false)
async function deleteRecords() {
  if(deleting.value) return
  const snapshot=request.value
  const {headers,params,groups}=snapshot
  const {hours,from,to,...common}=params
  deleting.value=true
  try {
    let keys=chosenKeys.value
    const selectedOnly=!!keys.length
    if(!selectedOnly) {
      const preview=await $fetch('/api/calls/delete',{method:'POST',headers,
        body:{preview:true,filters:groups.length?common:params.from && !params.to ? {...params,to:result.value?.cutoff} : params,groups:groups.length?groups:undefined}})
      if(!('keys' in preview) || !preview.keys?.length || snapshot!==request.value || chosen.size) return
      keys=preview.keys
    }
    const label=selectedOnly?t('Удалить выбранные CDR?'):t('Удалить все CDR по фильтру?')
    if(!window.confirm(label+' ('+keys.length+')\n'+t('Файлы сохранятся. Отменить удаление нельзя.'))) return
    await $fetch('/api/calls/delete',{method:'POST',body:{confirm:'delete-cdr-only',keys}})
    clearSelection()
    await refresh()
  } catch(error) {
    window.alert((error as {statusCode?:number}).statusCode===413?t('Сузьте выборку до 5000 CDR.'):t('Проверьте журнал CDR и права на удаление.'))
  } finally { deleting.value=false }
}
// Sort, page size and refresh change where a row appears, not its identity.
watch(() => {
  const { page, size, sort, dir, ...filters } = query.value
  return JSON.stringify([filters, request.value.groups])
}, clearSelection)
function openExport() {
  const cells = grid.value?.querySelectorAll<HTMLTableCellElement>('tbody tr:first-child td[data-field]')
  exportFields.value = cells?.length
    ? Array.from(cells).filter(td => td.offsetWidth > 0).map(td => td.dataset.field as CdrField)
    : displayed.value.map(c => c.key)
  exporting.value = true
}
watch(query, () => grid.value?.scrollTo(0, 0), { deep: true })

watch(columns, () => {
  if (!displayed.value.some(c => c.key === query.value.sort)) {
    query.value = { ...query.value, sort: displayed.value.find(c => sortable(c.key))?.key ?? 'calldate', dir: 'desc', page: 1 }
  }
})
function sortBy(key: CdrField) {
  const { sort, dir } = query.value
  query.value = { ...query.value, sort: key, dir: sort === key && dir === 'asc' ? 'desc' : 'asc', page: 1 }
}

function resolveSip(extra: CdrSearch, preferCode = false) {
  const { sip } = filters
  if (!extra.sipCode || sip === 'all' || extra.sipCode.startsWith(sip)) return { sip, extra }
  if (preferCode) return { sip: 'all', extra }
  const { sipCode, ...rest } = extra
  return { sip, extra: rest }
}
function submit(extra = advanced.value, fromDialog = false, period = selectedPeriod()) {
  if (!period) return
  const { size, sort, dir } = query.value
  omitted.value = false
  const resolved = resolveSip(extra, fromDialog)
  filters.sip = resolved.sip
  advanced.value = resolved.extra
  const sameWindow = period.from && period.from === query.value.from && period.to === query.value.to
  const ended = sameWindow && query.value.timeField && !combined.value.length ? { timeField: query.value.timeField } : {}
  query.value = { ...period, ...ended, ...resolved.extra, number: filters.number, sip: resolved.sip, size, sort, dir, page: 1 }
}
const askFilterReason = useAuditReason()
const auditAbort = new AbortController()
const auditBusy = ref(false)
const auditFailure = ref(false)
onBeforeUnmount(()=>auditAbort.abort())
async function auditedFilter(action:()=>void, values?:CdrSearch) {
  if(auditBusy.value) return
  auditFailure.value=false
  if(identity.value?.provider!=='voipmonitor' || !identity.value.nativeActions?.auditMode) return action()
  auditBusy.value=true
  try {
    const reason=await askFilterReason(11,auditAbort.signal)
    if(reason===null || auditAbort.signal.aborted) return
    const filters=!masked && values && Object.keys(values).length ? auditConditions(values) : null
    await $fetch('/api/calls/filter-audit',{method:'POST',retry:0,signal:auditAbort.signal,body:{filters,reason:reason||undefined}})
  } catch {
    auditFailure.value=!auditAbort.signal.aborted
    return
  } finally { auditBusy.value=false }
  if(!auditAbort.signal.aborted) action()
}
function submitToolbar() {
  const period=selectedPeriod()
  if(!period) return
  const snapshot={...filters}, extra=advanced.value
  const simple=!snapshot.number && snapshot.sip==='all' && !combined.value.length
  void auditedFilter(()=>{
    if(JSON.stringify(snapshot)===JSON.stringify(filters) && advanced.value===extra) submit(extra,false,period)
  },simple?extra:undefined)
}
function openSearch() {
  if (form.value?.reportValidity() && selectedPeriod()) searching.value = true
}
function applySearch(values: CdrSearch) {
  searching.value = false
  submit(values, true)
}
function removeFilter(key: keyof CdrSearch) {
  const values = { ...advanced.value }
  delete values[key]
  if (key === 'method') {
    delete values.methodMin
    delete values.methodMax
  }
  advanced.value = values
  const next = { ...query.value, page: 1 }
  delete next[key]
  if (key === 'method') {
    delete next.methodMin
    delete next.methodMax
  }
  query.value = next
}
function openTemplates() {
  const period = selectedPeriod()
  candidate.value = undefined
  if (period && !query.value.timeField && form.value?.checkValidity() && !combined.value.length && !advanced.value.dtmfSequence) {
    const { sip, extra } = resolveSip(advanced.value)
    const snapshot = period.hours !== undefined ? {hours:period.hours} : {from:period.from,to:journalCutoff(period)!}
    candidate.value = { ...snapshot, number: filters.number, sip, ...extra }
  }
  templatesOpen.value = true
}

function applyTemplates(items: CdrTemplate[]) {
  templatesOpen.value = false
  combined.value = items.length > 1 ? items : []
  from.value = to.value = ''
  if (items.length === 1) {
    const { number, sip, hours, from: start, to: end, ...extra } = items[0]!.values
    Object.assign(filters, { number, sip, hours: hours ?? 0 })
    if (start && end) {
      from.value = wallTime(Date.parse(start), zone.value)
      to.value = wallTime(Date.parse(end), zone.value)
      submit(extra, true, { from: start, to: end })
    } else submit(extra, true)
    return
  }
  Object.assign(filters, defaults, { hours: -1 })
  submit({})
}
function quickFilter(values: CdrSearch) {
  templatesOpen.value = false
  combined.value = []
  if (filters.hours === -1) defaultPeriod()
  filters.number = ''
  filters.sip = 'all'
  submit(values)
}
function removeTemplate(index: number) {
  combined.value = combined.value.filter((_, i) => i !== index)
  if (!combined.value.length) {
    const { from, to, hours, ...previous } = query.value
    query.value = { ...previous, ...defaultPeriod(), page: 1 }
  } else query.value = { ...query.value, page: 1 }
}
function reset() {
  clearSelection()
  if (notice.value) clearNotice()
  combined.value = []
  Object.assign(filters, defaults)
  submit({}, false, defaultPeriod())
}

function cell(row: CallRecord, key: CdrField) {
  switch (key) {
    case 'calldate':
    case 'callend': return row[key] ? formatSensorTime(row[key], true).replace(',', '') : '—'
    case 'duration':
    case 'connect_duration': return duration(row[key])
    case 'mos': return mos(row.a_mos_min_mult10, decimal.value) + ' / ' + mos(row.b_mos_min_mult10, decimal.value)
    case 'caller': case 'called': {
      const label = prefixName(row,key)
      return label ? row[key]+' · '+label : row[key] || '—'
    }
    case 'direction': return row.direction ? t(directionLabels[row.direction]) : '—'
    case 'id_sensor': return row.id_sensor ?? '—'
    case 'whohanged': return row.whohanged === 'caller' ? t('Откуда (A)') : row.whohanged === 'callee' ? t('Куда (B)') : '—'
    case 'payload': return codecName(row.payload)
    case 'price': return row.price || '—'
    case 'progress_time': return row.progress_time ?? '—'
    default: return row[key] || '—'
  }
}
</script>

<template>
  <main class="cdr compact-ui">
    <div class="cdr-heading">
      <h1><span>{{ t('Журнал звонков') }}</span><abbr :title="t('Журнал звонков')">CDR</abbr></h1>
      <dl class="summary">
        <div>
          <dt><button v-if="!identity?.nativeActions?.hideCdrGroups" class="summary-toggle" :title="t('Сводки CDR')" :aria-label="t('Сводки CDR')" :aria-expanded="summaries"
                      @click="summaries = !summaries"><ChartColumn /><span>{{ t('Сводки') }}</span></button>{{ t('Всего') }}</dt>
          <dd>{{ result?.total ?? '—' }}</dd>
        </div>
        <div><dt><PhoneIncoming class="answered" />{{ t('С ответом') }}</dt><dd>{{ result?.answered ?? '—' }}</dd></div>
        <div><dt><PhoneOff class="failed" />{{ t('Без ответа') }}</dt><dd>{{ result ? result.total - result.answered : '—' }}</dd></div>
        <div><dt><Clock3 />{{ t('Средний разговор') }}</dt><dd>{{ duration(result?.average) }}</dd></div>
      </dl>
      <div class="updates">
        <span v-if="result" class="updated" :class="{ failed: stale }"
              :title="stale ? t('Не удалось обновить. Показаны последние полученные данные.') : undefined">{{ t('Обновлено в') }} {{ formatTime(result.updated) }}</span>
        <label :title="tooLarge ? t('Авто · пауза') : query.page === 1 ? t('Обновление при изменениях через WebSocket') : t('Автообновление работает только на первой странице')">
          <input v-model="autoRefresh" type="checkbox" class="accent-blue-600" :disabled="query.page !== 1 || tooLarge">
          {{ query.page === 1 && !tooLarge ? t('Автообновление') : t('Авто · пауза') }}
        </label>
        <div class="export-tools">
          <button v-if="!simple && can('charts')" type="button" class="action" :aria-pressed="chartOpen" :title="t('Графики')"
                  @click="chartOpen = !chartOpen"><ChartColumn :size="14" />{{ t('Графики') }}</button>
          <button v-if="canExportCsv" type="button" class="action export" :aria-label="t('Экспорт CSV')" :title="t('Экспорт CSV')"
                  :disabled="busy || !result || (!result.total && !chosen.size)" @click="openExport">
            <Download :size="14" />CSV<span v-if="chosen.size" aria-live="polite" :title="t('Выбрано') + ' ' + chosen.size">· {{ chosen.size }}</span>
          </button>
          <button v-if="chosen.size && can('details') && (can('wav') || can('pcap'))" type="button" class="action files" :title="t('Скачать WAV или объединить PCAP')"
                  :aria-label="t('Файлы выбранных звонков')" @click="filesOpen = true">
            <FolderDown :size="15" /><span>{{ t('Файлы') }}</span>
          </button>
          <button v-if="identity?.cdrDeleteEnabled && !identity.restricted && !masked && can('details') && can('deleteCdr')"
                  type="button" class="action delete-cdr" :disabled="deleting || busy || stale || (!chosen.size && !result?.total)"
                  :title="chosen.size ? t('Удалить выбранные CDR?') : t('Удалить все CDR по фильтру?')" @click="deleteRecords">
            <Trash2 :size="14" /><span>{{ chosen.size ? t('Выбранные') : t('По фильтру') }}</span>
          </button>
          <button v-if="chosen.size" type="button" class="action clear" :title="t('Снять выделение')" :aria-label="t('Снять выделение')"
                  @click="clearSelection"><X :size="13" /></button>
        </div>
        <CdrCopyLink :hash="viewHash" :label="t('Копировать ссылку на выборку')" :sensitive="!!query.dtmfSequence || omitted" />
        <button class="action square" :aria-label="t('Обновить')" :title="t('Обновить')" :disabled="busy" @click="refresh()">
          <RefreshCw :size="14" :class="{ 'animate-spin': busy }" />
        </button>
      </div>
    </div>

    <p v-if="auditFailure" class="failed" role="alert">{{ t('Не удалось записать применение фильтра в журнал. Повторите попытку.') }}</p>
    <div class="toolbar">
      <form id="cdr-filter" ref="form" @submit.prevent="submitToolbar">
        <span v-if="masked" class="number-field masked" :title="t('Поиск и сортировка по номерам и скрытым полям отключены.')">
          <LockKeyhole :size="14" />{{ t('Номера скрыты') }}
        </span>
        <label v-else class="number-field">
          <Search :size="14" />
          <input v-model.trim="filters.number" type="search" class="control" :aria-label="t('Номер абонента')"
                 :placeholder="t('Номер абонента')" maxlength="40" pattern="[+0-9*#\-]*">
        </label>
        <select v-model="filters.hours" class="control period" :aria-label="t('Период')" :disabled="!!combined.length">
          <option v-if="combined.length" :value="-1">{{ t('Из шаблонов') }}</option>
          <option :value="1">{{ t('Последний час') }}</option>
          <option :value="24">{{ t('За 24 часа') }}</option>
          <option :value="168">{{ t('За 7 дней') }}</option>
          <option :value="720">{{ t('За 30 дней') }}</option>
          <option :value="0">{{ t('Интервал…') }}</option>
        </select>
        <select v-model="filters.sip" class="control sip" :aria-label="t('Ответ SIP')">
          <option value="all">{{ t('Все коды SIP') }}</option>
          <option v-for="n in [2,3,4,5,6]" :key="n" :value="String(n)">SIP {{ n }}xx</option>
        </select>
        <button type="button" class="action more" :aria-label="t('Фильтры CDR')" :title="t('Фильтры CDR')"
                :class="{ active: activeKeys.length }" @click="openSearch">
          <SlidersHorizontal :size="14" /><span>{{ t('Фильтры') }}</span>
        </button>
        <button class="action primary" :disabled="busy" :aria-label="t('Применить')" :title="t('Применить')">
          <ListFilter :size="14" /><span>{{ t('Применить') }}</span>
        </button>
        <button type="button" class="action" :disabled="busy" :aria-label="t('Сбросить')" :title="t('Сбросить')" @click="reset">
          <RotateCcw :size="13" /><span>{{ t('Сбросить') }}</span>
        </button>
      </form>
      <nav class="pagination" :aria-label="t('Страницы звонков')">
        <button v-if="!simple" class="action templates" :aria-label="t('Шаблоны')" :title="t('Быстрые фильтры и шаблоны')" :class="{ active: combined.length }"
                @click="openTemplates"><Bookmark :size="14" /><span>{{ t('Шаблоны') }}</span></button>
        <button v-if="!simple" class="action square" :aria-label="t('Столбцы')" :title="t('Столбцы')" @click="configuring = true"><Columns3 :size="15" /></button>
        <select class="control size" :aria-label="t('Строк на странице')" :title="t('Строк на странице')" :value="query.size"
                @change="query = { ...query, size: Number(($event.target as HTMLSelectElement).value), page: 1 }">
          <option v-for="n in pageSizes" :key="n" :value="n">{{ n }}</option>
        </select>
        <button class="action square" :aria-label="t('Назад')" :disabled="busy || query.page <= 1" @click="query.page--">
          <ChevronLeft :size="16" />
        </button>
        <span>{{ query.page }} {{ t('из') }} {{ pages }}</span>
        <button class="action square" :aria-label="t('Далее')" :disabled="busy || query.page >= pages" @click="query.page++">
          <ChevronRight :size="16" />
        </button>
      </nav>
    </div>

    <div v-if="tooLarge && result?.rows.length" class="link-notice" role="alert">
      {{ t('Превышено время запроса') }}. {{ t('Не удалось обновить. Показаны последние полученные данные.') }}
      {{ t('Сократите период или уточните фильтры. Автообновление приостановлено до следующего запроса.') }}
    </div>
    <div v-if="notice || pending || omitted" class="link-notice" role="status">
      {{ pending ? t('Загрузка звонка…') : t(notice) || t('Поиск восстановлен без последовательности DTMF. При необходимости введите её заново.') }}
      <button class="action square" :aria-label="t('Вернуться к журналу')" @click="clearNotice"><X :size="14" /></button>
    </div>
    <div v-if="!filters.hours" class="interval" @input="periodError = ''">
      <strong v-if="query.timeField === 'callend'">{{ t('По времени завершения звонка') }}</strong>
      <label>{{ t('С') }} <input v-model="from" form="cdr-filter" required class="control" type="datetime-local" step="1" :aria-label="t('С')"></label>
      <label>{{ t('До') }} <input v-model="to" form="cdr-filter" :required="!openEndAllowed" class="control" type="datetime-local" step="1" :aria-label="t('До')"></label>
      <span>{{ zoneLabel }} · {{ !to && openEndAllowed ? t('До текущего момента') : t('Конец интервала не включён') }}</span>
      <span v-if="periodError" class="failed" role="alert">{{ t(periodError) }}</span>
    </div>

    <div v-if="activeKeys.length || combined.length || hiddenSort" class="conditions" role="group" :aria-label="t('Активные фильтры')">
      <button v-if="hiddenSort" :title="t('Настроить столбцы')" @click="configuring = true">
        {{ t('Сортировка ·') }} {{ t(hiddenSort.label) }}
        <component :is="query.dir === 'desc' ? ArrowDown : ArrowUp" :size="12" />
      </button>
      <template v-for="(item, index) in combined" :key="item.name">
        <b v-if="index">{{ t('ИЛИ') }}</b>
        <button :title="item.name" :aria-label="t('Убрать шаблон ·') + ' ' + item.name" @click="auditedFilter(()=>removeTemplate(index))">
          <span>{{ item.name }}</span><X :size="12" />
        </button>
      </template>
      <b v-if="combined.length && activeKeys.length">{{ t('И') }}</b>
      <button v-for="key in activeKeys" :key="key" :title="filterLabel(key)"
              :aria-label="t('Убрать ·') + ' ' + t(searchLabels[key])" @click="auditedFilter(()=>removeFilter(key))">
        <span>{{ filterLabel(key) }}</span><X :size="12" />
      </button>
    </div>
    <div class="cdr-body">
    <div ref="grid" class="records" :class="{ custom, simple }">
      <table :aria-label="t('Завершённые звонки')" :style="layout && { '--fields-width': layout.minimum + 'px' }">
        <thead>
          <tr>
            <th v-if="!simple" class="pick" scope="col">
              <label :title="t('Выбрать все звонки на странице')"><input type="checkbox" :aria-label="t('Выбрать все на странице')"
                :checked="allChecked" :indeterminate="mixed" :disabled="busy || !pageRows.length" @change="togglePage"></label>
            </th>
            <th v-for="col in displayed" :key="col.key" :class="col.css" :data-field="col.key"
                :style="layout && { width: layout.flexible.has(col.key) ? 'auto' : col.width + 'px' }"
                :aria-sort="query.sort === col.key ? (query.dir === 'desc' ? 'descending' : 'ascending') : undefined">
              <button class="sort" :disabled="!sortable(col.key)" :title="t(col.label)" :aria-label="t('Сортировать ·') + ' ' + t(col.label)" @click="sortBy(col.key)">
                <span v-if="col.key === 'duration'"><span class="full-label">{{ t('Длительность') }}</span><span class="mobile-label">{{ t('Длит.') }}</span></span>
                <span v-else>{{ t(col.label) }}<span v-if="col.key === 'caller'" class="mobile-label"> {{ t('/ Куда') }}</span><span
                  v-if="col.key === 'calldate' || col.key === 'callend'" class="zone">, {{ zoneLabel }}</span></span>
                <component :is="query.dir === 'desc' ? ArrowDown : ArrowUp" v-if="query.sort === col.key" :size="12" />
              </button>
            </th>
            <th v-if="!simple || hasRecordingActions" class="details" :aria-label="t(simple ? 'Запись разговора' : 'Карточка')" />
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, index) in pageRows" :key="row.ID + row.calldate" :class="{ chosen: checked(row) }" @click="can('details') && openCall(row)">
            <td v-if="!simple" class="pick" @click.stop>
              <label :title="t('Shift + щелчок для диапазона')"><input type="checkbox" :checked="checked(row)" :disabled="busy"
                :aria-label="t('Выбрать CDR №') + row.ID" @click="toggle(index, $event)"></label>
            </td>
            <td v-for="col in displayed" :key="col.key" :class="col.css" :data-field="col.key" :title="String(cell(row, col.key))">
              <HostAddress v-if="col.key === 'source'" :address="row.source" :port="row.sourcePort" :resolved="row.sourceLabel" compact />
              <HostAddress v-else-if="col.key === 'destination'" :address="row.destination" :port="row.destinationPort" :resolved="row.destinationLabel" compact />
              <span v-else-if="col.key==='caller' || col.key==='called'">{{ row[col.key] || '—' }}<span class="prefix-label">{{ prefixName(row,col.key) }}</span></span>
              <span v-else :class="col.key === 'lastSIPresponseNum' ? sipClass(row.lastSIPresponseNum) : undefined">{{ cell(row, col.key) }}</span>
            </td>
            <td v-if="!simple || hasRecordingActions" class="details">
              <button v-if="hasRecordingActions" :aria-label="t('Запись разговора')+' #'+row.ID"
                      :title="t('Запись разговора')" @click.stop="recording = row"><Headphones :size="15" /></button>
              <button v-else-if="can('details')" :aria-label="t('Детали')" :title="ticketed.has(callFragment(row)) ? t('Есть обращения') : noted.has(callFragment(row)) ? t('Есть заметки') : t('Детали звонка')" @click.stop="openCall(row)">
                <span v-if="!ticketed.has(callFragment(row)) || !noted.has(callFragment(row))">{{ t('Детали') }}</span>
                <Ticket v-if="ticketed.has(callFragment(row))" :size="14" color="#13705b" role="img" :aria-label="t('Есть обращения')" />
                <StickyNote v-if="noted.has(callFragment(row))" :size="14" color="#ac6107" role="img" :aria-label="t('Есть заметки')" />
                <ChevronRight v-else-if="!ticketed.has(callFragment(row))" :size="14" />
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-if="!result?.rows.length" class="empty" role="status">
        <RefreshCw v-if="busy" class="animate-spin" /><Database v-else-if="error" /><Search v-else />
        <h2>{{ busy ? t('Загрузка звонков') : periodLimitError ? t('Слишком большой период') : tooLarge ? t('Превышено время запроса') : error ? t('Журнал недоступен') : t('Звонков не найдено') }}</h2>
        <p v-if="periodLimitError">{{ t('По времени начала звонка в часовом поясе интервала. Период поиска до 366 дней.') }}</p>
        <p v-else-if="tooLarge">{{ t('Сократите период или уточните фильтры. Автообновление приостановлено до следующего запроса.') }}</p>
        <p v-else-if="headerError">{{ t('Заголовок недоступен. Уберите условие или выберите другое поле.') }}</p>
        <p v-else-if="groupError">{{ t('Группа удалена или недоступна. Уберите условие или выберите другую группу.') }}</p>
        <p v-else-if="!busy">{{ error ? t('Проверьте подключение к MySQL.') : t('Измените период или условия поиска.') }}</p>
      </div>
    </div>
    <LazyJournalChart v-if="chartOpen" :query="snapshotQuery" :groups="request.groups" :updated="result?.updated"
                      :busy="busy" @close="chartOpen = false" />
    </div>
    <div v-if="summaries && !identity?.nativeActions?.hideCdrGroups" class="panels">
      <LazyCdrSummary v-for="side in (wide ? ['calls', 'addresses'] as const : ['all'] as const)" :key="side"
                      :side="side" :updated="result?.updated" :query="snapshotQuery" :groups="request.groups"
                      :busy="busy" @select="drillDown" @close="summaries = false" />
    </div>
    <LazyCdrFiles v-if="filesOpen" :keys="Array.from(chosen.values())" @close="filesOpen = false" />
    <LazyCdrExport v-if="canExportCsv && exporting && result" :keys="chosenKeys" :fields="exportFields"
                   :total="result.total" :updated="result.updated" :query="snapshotQuery" :groups="request.groups"
                   @close="exporting = false" />
    <LazyCdrTemplates v-if="templatesOpen" :current="candidate" :active="combined"
                      :sensitive="!!advanced.dtmfSequence" :period-valid="!periodError"
                      @close="templatesOpen = false" @apply="items=>auditedFilter(()=>applyTemplates(items))" @quick="values=>auditedFilter(()=>quickFilter(values),values)" />
    <LazyCdrSearchDialog v-if="searching" :values="advanced" @close="searching = false" @apply="applySearch" />
    <CdrColumns :defaults="initialColumns" v-model="columns" v-model:visible="configuring" />
    <Dialog v-if="recording" visible modal class="compact-ui vm-dialog" :style="{width:'min(530px, 96vw)'}"
            :header="t('Запись разговора')+' · CDR #'+recording.ID" :close-button-props="{ 'aria-label': t('Закрыть') }"
            @update:visible="recording = undefined">
      <div class="simple-audio">
        <CallAudio :id="recording.ID" :date="recording.calldate" />
      </div>
    </Dialog>
    <CallDetails v-if="selected && can('details')" :visible="visible" :pending="pending" :call="selected" :view-hash="viewHash"
                 :caller-label="prefixName(selected,'caller')" :called-label="prefixName(selected,'called')"
                 :ticketed="ticketed.has(callFragment(selected))" @tickets="markTickets"
                 :noted="noted.has(callFragment(selected))" @notes="markNotes" @update:visible="!$event && closeCall()" />
  </main>
</template>

<style scoped>
.cdr {
  container-type: inline-size;
  height: 100%;
  min-height: 255px;
  display: flex;
  flex-direction: column;
  background: white;
  font-size: 12px;
}
.cdr-heading, .toolbar, .summary, .summary div, dt, .updates, .updates label, form, .pagination {
  display: flex;
  align-items: center;
}
.cdr-heading, .toolbar {
  flex-wrap: wrap;
  gap: 6px 16px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--ui-line);
}
.cdr-heading { padding-block: 4px; background: var(--ui-toolbar) }
.cdr h1 { font-size: 15px; line-height: 22px; font-weight: 650; letter-spacing: -.2px }
h1 abbr { display: none; text-decoration: none }
.summary { gap: 14px; color: var(--ui-muted) }
.summary div, dt, .updates label { gap: 5px }
.summary div:first-child { padding-left: 14px; border-left: 1px solid #ced6df }
dt svg { width: 13px; height: 13px }
.summary-toggle { display: flex; align-items: center; gap: 4px; padding: 3px 5px; border: 1px solid #cbd4df; border-radius: 4px; background: white; color: #1959be }
.summary-toggle:hover, .summary-toggle[aria-expanded=true] { border-color: #9bbfee; background: #e5f0ff }
.summary-toggle svg { display: block; width: 15px; height: 15px }
.panels { display: flex; min-height: 0; max-height: min(34%, 260px); border-top: 2px solid #b6c8de }
@container (min-width: 961px) and (max-width: 1110px) {
  .summary-toggle span { display: none }
}
@container (max-width: 690px) {
  .summary-toggle span { display: none }
}
dd { font-weight: 650; color: #17243b }
.updates, .pagination { margin-left: auto; gap: 8px; color: var(--ui-muted) }
.updates label { cursor: pointer; font-size: 12px; font-weight: 500; white-space: nowrap }
.updated { margin-right: 6px }
.cdr .control { border-color: #cbd4df; font-weight: 400; color: #283951 }
.cdr .control:focus { outline: 2px solid #93bcf5; outline-offset: 0 }
.cdr .square { width: 28px; padding: 0 }
.export-tools { display: flex }
.export-tools .export:has(span) { color: #1551ac; background: #eaf2ff; border-color: #afcdf7; border-radius: 4px 0 0 4px }
.export-tools .files { border-left: none; border-color: #afcdf7; border-radius: 0; color: #1551ac }
.export-tools .clear { padding-inline: 5px; border-left: none; border-color: #afcdf7; border-radius: 0 4px 4px 0; color: #1551ac }
.toolbar { gap: 6px 10px }
form { flex: 1 1 auto; gap: 6px; min-width: 0 }
.number-field { flex: 1 1 215px; max-width: 295px; position: relative; min-width: 120px }
.number-field svg { position: absolute; left: 8px; top: 50%; transform: translateY(-50%); color: #67788e }
.number-field.masked { display: flex; align-items: center; padding-left: 28px; color: var(--ui-muted); min-height: 28px }
.number-field .control { padding-left: 28px }
.number-field .control::placeholder { color: #667891 }
.period { width: 133px }
.sip { width: 121px }
.link-notice { display: flex; padding: 3px 10px; align-items: center; justify-content: space-between; gap: 8px; background: #fff7e2; color: #794700; border-bottom: 1px solid var(--ui-line) }
.link-notice button { flex: none }
.conditions { display: flex; gap: 5px; padding: 4px 10px; overflow-x: auto; flex: none; border-bottom: 1px solid var(--ui-line) }
.conditions b { align-self: center; color: var(--ui-muted); font-weight: 500; font-size: 11px }
.conditions button, .cdr .more.active, .cdr .templates.active { background: #eaf2ff; border: 1px solid #afcdf7; color: #1551ac }
.conditions button { display: flex; align-items: center; gap: 5px; flex: none; border-radius: 4px; padding: 2px 6px }
.conditions span { max-width: 190px; text-overflow: ellipsis; white-space: nowrap; overflow: hidden }
.conditions button:hover { border-color: #215cd9 }
.pagination { white-space: nowrap }
.pagination > span { min-width: 46px; text-align: center }
.cdr-body { display: flex; flex: 1; min-height: 0 }
.cdr-body .records { min-width: 0 }
@container (max-width: 850px) { .cdr-body { flex-direction: column } }
.records { flex: 1; min-height: 0; overflow: auto; scrollbar-color: #c1ccda #f4f6f9 }
table { table-layout: fixed; border-collapse: separate; border-spacing: 0; font-size: 12.5px; line-height: 17px }
thead { position: sticky; top: 0; z-index: 1 }
.cdr th, .cdr td { padding: 0 9px; overflow: hidden; text-overflow: ellipsis; height: 25px; border-bottom: 1px solid #e6ebf0 }
.cdr th {
  border-top: 0;
  border-bottom-color: #c9d2de;
  border-right: 1px solid var(--ui-line);
  height: 28px;
  background: var(--ui-heading);
  color: var(--ui-label);
  font-size: 12px;
  font-weight: 600;
}
.cdr th:last-child { border-right: 0 }
tbody tr { cursor: pointer }
tbody tr:nth-child(even) { background: #f8fafc }
tbody tr:hover, tbody tr:focus-within { background: #e7f1ff }
.records { --pick-width: 30px; --details-width: 80px }
.custom table { min-width: calc(var(--fields-width) + var(--pick-width) + var(--details-width)) }
.cdr .pick { width: var(--pick-width); padding: 0; user-select: none }
.pick label { display: grid; place-items: center; min-height: 24px; cursor: pointer }
.pick input { width: 14px; height: 14px; accent-color: #215cd9; cursor: pointer }
.cdr tbody tr.chosen, .custom tbody tr.chosen td.details { background: #ddecff }
.cdr tbody tr.chosen:hover { background: #cee3ff }
.sort { display: flex; width: 100%; gap: 3px; align-items: center; height: 100%; text-align: inherit }
.sort > span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis }
.sort:enabled:hover, .sort svg { color: #215cd9 }
.sort:disabled { cursor: default; opacity: 1 }
.sort svg { flex: none }
.sort:focus-visible { outline-offset: -2px }
.elapsed .sort, .talk .sort, .mos .sort { justify-content: flex-end }
.response .sort { justify-content: center }
.interval { display: flex; align-items: center; gap: 6px 12px; flex-wrap: wrap; padding: 6px 10px; border-bottom: 1px solid var(--ui-line); color: var(--ui-muted) }
.interval label { display: flex; gap: 5px; align-items: center }
.interval .control { width: 223px; padding-inline: 5px }
.cdr .size { width: 57px; padding-inline: 4px }
.custom .details { position: sticky; right: 0; width: var(--details-width); border-left: 1px solid var(--ui-line) }
.custom td.details { background: white }
.custom tbody tr:hover td.details { background: #e7f1ff }
.id { width: 6% }
.start { width: 150px }
.ip { width: 11% }
td.ip, td.id { color: var(--ui-muted); font-size: 12px }
.from, .to { font-weight: 500 }
.prefix-label { color:var(--ui-muted); font-weight:400 }
.prefix-label:not(:empty)::before { content:' · ' }
.response { width: 57px; text-align: center }
.response span { font-weight: 650 }
.elapsed, .talk, .mos { text-align: right }
.elapsed { width: 106px }
.talk { width: 86px }
.mos { width: 91px }
.details { width: 80px }
.cdr td.details { padding: 0 }
.details button { display: flex; width: 100%; height: 24px; justify-content: center; align-items: center; color: #1959be; font-size: 12px; gap: 3px }
.details button:focus-visible { outline-offset: -3px }
.empty { padding: 36px 12px; color: var(--ui-muted); text-align: center }
.empty svg { margin: 0 auto 6px; width: 18px }
.empty h2 { font-weight: 600; color: #32465e; font-size: 14px }
.mobile-label { display: none }
@container (max-width: 1090px) {
  .templates span { display: none }
  .cdr .templates { padding-inline: 6px }
  .records:not(.custom) .ip { display: none }
}
@container (max-width: 1280px) {
  .updates:has(.clear) .updated, .updates:has(.delete-cdr) .updated, .delete-cdr span { display: none }
}
@container (max-width: 1120px) {
  .export-tools .files span { display: none }
  .cdr .export-tools .files { padding-inline: 6px }
}
@container (max-width: 1110px) {
  .updated { display: none }
  .summary { gap: 10px }
  .details { width: 34px }
  .details button span { display: none }
}
@container (max-width: 975px) {
  form button span { display: none }
}
@container (max-width: 960px) {
  .summary { order: 3; width: 100%; justify-content: space-between }
  .summary div:first-child { border: 0; padding: 0 }
  .cdr th, .cdr td { padding-inline: 6px }
  .records:not(.custom) .id { display: none }
  .start { width: 134px }
  .elapsed { width: 99px }
  .talk, .mos { width: 76px }
  .response { width: 44px }
  .period { width: 124px }
  .sip { width: 111px }
}
@container (max-width: 690px) {
  .cdr .control, .cdr .action { height: 33px }
  .cdr .square { width: 33px }
  .toolbar { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr) auto auto auto; gap: 6px; padding: 6px 8px }
  form { display: contents }
  .number-field { grid-area: 1 / 1 / 2 / -1; max-width: none; margin-right: 266px; min-width: 0 }
  form .sip, form .period { width: 100% }
  .pagination { grid-area: 1 / 1 / 2 / -1; gap: 4px; z-index: 1; background: white; padding-left: 6px }
  .summary { font-size: 11px; gap: 3px; flex-wrap: wrap }
  dt svg { display: none }
  .cdr-heading { gap: 4px; padding: 4px 8px }
  .cdr h1 { font-size: 14px }
  .updates { gap: 6px }
  .summary div { gap: 4px }
  .interval label { justify-content: space-between; min-width: 250px }
  .records.custom { --details-width: 36px }
  .custom .details button { height: 34px }
}
.simple-audio { display: flex; flex-wrap: wrap; gap: 6px; padding: 10px; container: call-window / inline-size }
.simple-audio :deep(p) { width: 100%; color: var(--ui-muted); font-size: 12px }
.simple-audio :deep([role=alert]) { color: #bb3447 }
.records.simple tbody tr { cursor: default }
.records:not(.custom) { container: adaptive / inline-size }
@container adaptive (max-width: 690px) {
  .talk, .mos, th.to { display: none }
  .mobile-label { display: inline }
  table, thead, tbody { display: block }
  tr {
    display: grid;
    grid-template-columns: 30px 90px minmax(0, 1fr) 42px 62px 34px;
    align-items: center;
    border-bottom: 1px solid var(--ui-line);
  }
  .cdr th, .cdr td { border: 0; height: auto; padding: 0 5px }
  .cdr th { padding-block: 5px }
  .cdr th, .cdr td, .details, .response { width: auto }
  thead { background: #edf1f6 }
  .zone, .full-label { display: none }
  tbody tr { grid-template-rows: 20px 20px; padding-block: 2px }
  td.pick, td.start, td.elapsed, td.response, td.details { grid-row: 1 / 3 }
  .pick label { min-height: 36px }
  .pick input { width: 16px; height: 16px }
  td.start { white-space: normal; font-size: 12px }
  .simple tr { grid-template-columns: 90px 62px minmax(0, 1fr) 42px 34px }
  .simple tr:not(:has(.details)) { grid-template-columns: 90px 62px minmax(0, 1fr) 42px }
  .simple .details { grid-column: -2 }
  td.from { grid-area: 1 / 3 }
  td.to { grid-area: 2 / 3; color: var(--ui-muted) }
  .details button { height: 40px }
  .details button svg { width: 17px; height: 17px }
}
@container (max-width: 465px) {
  .updates { gap: 4px }
  .updates:has(.delete-cdr) { flex-wrap:wrap; justify-content:flex-end; max-width:100% }
  .updates:has(.delete-cdr) .export-tools { flex-wrap:wrap; justify-content:flex-end }
  .export svg { display: none }
  .cdr .export-tools .clear { padding-inline: 4px }
  .summary { display: grid; grid-template-columns: 1fr 1.3fr; font-size: 12px; gap: 1px 14px }
  .summary div { justify-content: space-between }
  .summary div:nth-child(even) { padding-left: 10px; border-left: 1px solid var(--ui-line) }
  .cdr .control { padding-inline: 5px }
  .number-field .control { padding-left: 28px }
  .cdr .action { padding-inline: 7px }
  .number-field { margin-right: 0 }
  .pagination { grid-row: 3; margin: 0; padding: 0 }
  .pagination .size { margin-right: auto }
}
@container (max-width: 385px) {
  h1 span { display: none }
  h1 abbr { display: inline }
}
@container adaptive (max-width: 465px) {
  td.from, td.to { font-size: 11.5px }
  tr { grid-template-columns: 27px 82px minmax(0, 1fr) 38px 55px 27px }
  .cdr .pick { width: 27px }
  .cdr td.from, .cdr td.to { padding-inline: 3px }
}
</style>
