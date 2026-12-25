<script setup lang="ts">
import { ChevronDown, ChevronLeft, ChevronRight, RefreshCw, RotateCcw, Search } from '@lucide/vue'
import { nativeActivities, nativeAuditSize, type NativeAuditFilter, type NativeAuditPage } from '#shared/nativeAudit'

const { identity } = useAccess()
const personal = computed(() => !!identity.value?.restricted)
const { t, locale } = useUiLanguage()
const { zone, formatTime, zoneLabel } = useTimeZone()
const connection = useState<string>('connection')
useHead(() => ({ title: t('Аудит') + ' · VoIPmonitor' }))
const blank = () => ({ search:'', from:'', to:'' })
const form = reactive(blank())
const expanded = ref<number>()
const nativePage = shallowRef<NativeAuditPage>()
const current = nativePage
const pages = computed(() => Math.max(1, Math.ceil((current.value?.total ?? 0) / nativeAuditSize)))
const error = ref('')
const busy = ref(false)
const scroll = ref<HTMLElement>()
let controller: AbortController | undefined
let nativeFilters:Partial<NativeAuditFilter> = {}
const stamp = (value: string) => value ? Date.parse(utcInstant(value, zone.value)) : undefined
function apply() {
  let from, to
  try { from = stamp(form.from); to = stamp(form.to) }
  catch (e) { error.value = (e as Error).message; return }
  if (from != null && to != null && from >= to) { error.value = 'Начало должно быть раньше конца интервала.'; return }
  const {search}=form
  nativeFilters={search:search.trim() || undefined,from,to}
  void load(1)
}
async function load(page: number, before?: number) {
  expanded.value = undefined
  controller?.abort()
  controller = new AbortController()
  const { signal } = controller
  busy.value = true
  error.value = ''
  try {
      const data=await $fetch('/api/native-audit',{query:{...nativeFilters,page,before},signal,retry:0})
      if(signal.aborted) return
      nativePage.value=data
    connection.value = 'На связи'
    if (scroll.value) scroll.value.scrollTop = 0
  } catch {
    if (signal.aborted) return
    nativePage.value = undefined
    connection.value = 'Ошибка'
    error.value = 'Не удалось загрузить журнал аудита.'
  } finally { if (!signal.aborted) busy.value = false }
}
function reset() { Object.assign(form, blank()); apply() }
watch(zone, (_, previous) => {
  for (const key of ['from','to'] as const) {
    if (!form[key]) continue
    try { form[key] = wallTime(Date.parse(utcInstant(form[key], previous)), zone.value) }
    catch (e) { error.value = (e as Error).message }
  }
})
onMounted(() => { connection.value = 'Подключение'; apply() })
onBeforeUnmount(() => controller?.abort())
</script>

<template>
  <section class="compact-ui vm-list audit">
    <header class="vm-bar">
      <h1>{{ personal ? t('Мои действия') : t('Аудит') }}</h1>
      <span>{{ t('События') }} · <b>{{ current?.total.toLocaleString(locale) ?? '—' }}</b></span>
      <span>{{ zoneLabel }}</span>
      <button class="action push" :disabled="busy" @click="apply"><RefreshCw :size="14" />{{ t('Обновить') }}</button>
      <div v-if="current" class="paging">
        <button class="action" :disabled="busy || current.page <= 1" :aria-label="t('Предыдущая страница')" @click="load(current.page-1,current.before)"><ChevronLeft :size="14" /></button>
        <span>{{ current.page }} {{ t('из') }} {{ pages }}</span>
        <button class="action" :disabled="busy || current.page >= pages" :aria-label="t('Следующая страница')" @click="load(current.page+1,current.before)"><ChevronRight :size="14" /></button>
      </div>
    </header>
    <form class="vm-bar filters" @submit.prevent="apply">
      <input v-model="form.search" class="control native-search" maxlength="128"
             :placeholder="t('Пользователь или причина')" :aria-label="t('Пользователь или причина')">
      <label>{{ t('С') }}<input v-model="form.from" type="datetime-local" step="1" class="control"></label>
      <label>{{ t('До') }}<input v-model="form.to" type="datetime-local" step="1" class="control"></label>
      <span>{{ t('Конец интервала не включён') }}</span>
      <button class="action primary push" :disabled="busy"><Search :size="14" />{{ t('Применить') }}</button>
      <button class="action" type="button" @click="reset"><RotateCcw :size="14" />{{ t('Сбросить') }}</button>
    </form>
    <p v-if="error" class="vm-bar failed" role="alert">{{ t(error) }}</p>
    <div ref="scroll" class="vm-scroll" :aria-busy="busy">
      <p v-if="busy && !current" class="vm-empty">{{ t('Загрузка…') }}</p>
      <p v-else-if="current && !current.rows.length" class="vm-empty">{{ t('События не найдены') }}</p>
      <table v-else-if="nativePage" class="native-log" :aria-label="t('Аудит')">
        <thead><tr>
          <th style="width:180px">{{ t('Время') }}</th><th style="width:19%">{{ t('Пользователь') }}</th>
          <th style="width:24%">{{ t('Действие') }}</th><th>{{ t('Причина') }}</th>
        </tr></thead>
        <tbody>
          <template v-for="row in nativePage.rows" :key="row.id">
            <tr :class="{ selected: expanded === row.id }">
              <td :data-label="t('Время')">
                <span class="event-time">
                  <button v-if="row.linked" class="expand" :disabled="busy" :aria-expanded="expanded === row.id"
                          :aria-label="t('Связанные звонки')" :title="t('Связанные звонки')"
                          @click="expanded = expanded === row.id ? undefined : row.id">
                    <ChevronDown v-if="expanded === row.id" :size="14" /><ChevronRight v-else :size="14" />
                  </button>
                  {{ row.at===null?'—':formatTime(row.at,true) }}
                </span>
              </td>
              <td :data-label="t('Пользователь')">{{ row.username || '—' }}</td>
              <td :data-label="t('Действие')">{{ row.activity===null ? '—' : nativeActivities[row.activity]
                ? t(nativeActivities[row.activity]!) : t('Неизвестное действие')+' #'+row.activity }}</td>
              <td :data-label="t('Причина')">{{ row.reason || '—' }}</td>
            </tr>
            <tr v-if="row.linked && expanded === row.id">
              <td colspan="4" class="related"><LazyNativeAuditCalls :key="zone" :id="row.id" /></td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.push { margin-left:auto }
.paging, label { display:flex; align-items:center; gap:5px; font-size:12px }
.filters { gap:4px 6px; flex:none }
.filters > .control { flex:1 1 124px; width:0 }
.filters > .control:first-child, .filters > select:first-of-type { flex-basis:185px }
label .control { width:207px; padding-inline:5px }
.link { max-width:100%; overflow:hidden; text-overflow:ellipsis; color:#1551ac; text-align:left; vertical-align:middle }
.link:hover { text-decoration:underline }
.vm-list td { height:24px }
.event-time { display:flex; align-items:center; gap:3px; white-space:normal }
.expand { display:grid; place-items:center; width:20px; flex:none; height:20px; color:#1551ac }
.expand:hover, .selected { background:#e9f2ff }
.native-log td.related { grid-column:1/-1; padding:0; white-space:normal }
.native-log td { white-space:pre-wrap; overflow-wrap:anywhere }
@container (max-width:890px) {
  .vm-list td { height:auto }
  .link { overflow-wrap:anywhere; min-height:24px }
  .filters { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); max-height:45%; overflow:auto }
  .filters > .control { width:100% }
  .native-search { grid-column:1/-1 }
  label .control { width:100%; min-width:0 }
  .filters span { grid-column:1/-1 }
  .filters .push { margin-left:0 }
}
@container (max-width:550px) {
  label { grid-column:1/-1; display:grid; grid-template-columns:32px minmax(0,1fr) }
  .filters span { display:none }
  .paging { margin-left:auto }
}
</style>
