<script setup lang="ts">
import { Search, Send, Power, Mail, CalendarClock, Copy, SlidersHorizontal, Trash2, Check, Pencil, Users, Plus, X, ChevronLeft, ChevronRight, RefreshCw } from '@lucide/vue'
import { nativeReportRename, reportTypeNames, type NativeReportView, type NativeReportPage } from '#shared/nativeReports'

const props = defineProps<{ view: NativeReportView }>()
const { t } = useUiLanguage()
const sent = props.view === 'sent'
const { identity } = useAccess()
const creation = computed(() => !sent ? identity.value?.nativeActions?.reportCreate : undefined)
const creating = ref(false)
const created = ref(false)
const page = ref(1)
const { data, status, refresh } = useFetch<NativeReportPage>('/api/native-reports', {
  query: { view: props.view, page }, retry: 0, server: false,
})
const connection = useState<string>('connection')
watchEffect(() => {
  connection.value = status.value === 'success' ? 'БД на связи' : status.value === 'error' ? 'БД недоступна' : 'Подключение'
})
const removing = ref<NativeReportPage['rows'][number]>()
const copying = ref<NativeReportPage['rows'][number]>()
const sharing = ref<NativeReportPage['rows'][number]>()
const settings = ref<NativeReportPage['rows'][number]>()
const schedule = ref<NativeReportPage['rows'][number]>()
const output = ref<NativeReportPage['rows'][number]>()
const preview = ref<NativeReportPage['rows'][number]>()
const archive = ref<NativeReportPage['rows'][number]>()
const running = ref<{row:NativeReportPage['rows'][number],action:'send'|'enable'|'disable'}>()
const notice=ref('')
async function afterRun(message:string) {
  running.value=undefined
  notice.value=message
  created.value=false
  await refresh()
}
const parameters = ref<NativeReportPage['rows'][number]>()
const editable = computed(() => !sent && data.value?.rows.some(row => row.editable))
const draft = ref<{id:number, previous:string|null, name:string}>()
const saving = ref(false)
const warning = ref('')
const vFocus = { mounted(input:HTMLInputElement) { input.focus() } }
async function afterDelete() {
  removing.value = undefined
  if (page.value > 1 && data.value?.rows.length === 1 && !data.value.more) page.value--
  else await refresh()
}
async function afterCreate() {
  copying.value = undefined
  creating.value = false
  created.value = true
  if (page.value === 1) await refresh()
  else page.value = 1
}
function edit(row: NativeReportPage['rows'][number]) {
  created.value = false
  draft.value = {id:row.id, previous:row.name, name:row.name ?? ''}
  warning.value = ''
}
async function save() {
  if (saving.value || !draft.value) return
  const change = nativeReportRename.safeParse(draft.value)
  if (!change.success) {
    warning.value = 'Введите от 1 до 255 символов. Используйте буквы, цифры, пробелы и простые знаки препинания.'
    return
  }
  if (change.data.name === change.data.previous) {
    draft.value = undefined
    return
  }
  saving.value = true
  try {
    await $fetch('/api/native-reports', {method:'PUT', query:{view:'definitions'}, body:change.data, retry:0})
    draft.value = undefined
    await refresh()
  } catch (e) {
    warning.value = [403,409].includes((e as {statusCode?:number}).statusCode ?? 0)
      ? 'Отчёт или права изменились. Отмените правку и обновите список.'
      : 'Не удалось сохранить изменения.'
  } finally { saving.value = false }
}
const headings = sent ? ['Отчёт','Дата отчёта','Время отправки','Тема','Получатели']
  : ['Описание','Тип','Период','Часовой пояс','Последний запуск','Доступ','Статус']
function cells(row: NativeReportPage['rows'][number]) {
  if (sent) return [row.name, row.day, row.sentAt, row.subject, row.recipients]
  const type = row.type == null ? null : reportTypeNames[row.type]
  const period = row.runMode==='every' ? t('Интервал') : row.month==='current' ? t('Текущий месяц') :
    row.month==='previous' ? t('Предыдущий месяц') : row.days==null ? null : row.days+' '+t('дн.')
  return [row.name, type ? t(type) : row.type, period, row.zone, row.lastRun,
    t(row.private ? 'Частный' : 'Общий'), t(row.disabled ? 'Отключён' : row.previewable===false ? 'Не выполняется' :
      row.mailIssue==='smtp' ? 'Почта не настроена' : row.mailIssue==='recipients' ? 'Проверьте получателей' :
      row.mailIssue==='partial' ? 'Часть адресов исключена' : 'Включён')]
}
</script>

<template>
  <div class="vm-bar native-pages">
    <button v-if="creation" class="action primary" :disabled="creating || !!draft || status !== 'success'" @click="created = false; creating = true"><Plus :size="13" />{{ t('Новый отчёт RTP') }}</button>
    <span role="status">{{ notice ? t(notice) : created ? t('Отчёт создан и отключён.') : editable && !creating ? t('Изменить описание') : creation || data?.rows.some(row => row.shareable || row.configurable || row.schedulable || row.hasOutput || row.hasParameters || row.deletable || row.duplicable) ? '' : t('Только чтение') }}</span>
    <button class="action" :disabled="creating || !!draft || status === 'pending'" @click="created = false; refresh()"><RefreshCw :size="13" />{{ t('Обновить') }}</button>
    <nav>
      <button class="action" :aria-label="t('Назад')" :disabled="creating || !!draft || page === 1 || status === 'pending'" @click="created = false; page--"><ChevronLeft :size="14" /></button>
      <b>{{ t('Страница') }} {{ page }}</b>
      <button class="action" :aria-label="t('Далее')" :disabled="creating || !!draft || !data?.more || status !== 'success'" @click="created = false; page++"><ChevronRight :size="14" /></button>
    </nav>
  </div>
  <NativeReportCreate v-if="creation && creating" :policy="creation" @cancel="creating = false" @created="afterCreate" />
  <NativeReportDelete v-if="removing" :report="removing" @close="removing = undefined" @deleted="afterDelete" />
  <NativeReportCopy v-if="copying" :report="copying" @close="copying = undefined" @saved="afterCreate" />
  <NativeReportAccess v-if="sharing" :report="sharing" @close="sharing = undefined" @saved="sharing = undefined; refresh()" />
  <NativeReportSettings v-if="settings" :report="settings" @close="settings = undefined" @saved="settings = undefined; refresh()" />
  <NativeReportSchedule v-if="schedule" :report="schedule" @close="schedule = undefined" @saved="schedule = undefined; refresh()" />
  <Teleport to="body">
    <NativeReportArchive v-if="archive" :report="archive" @close="archive = undefined" />
    <NativeReportRun v-if="running" :report="running.row" :action="running.action" @close="running = undefined" @done="afterRun" />
    <NativeReportPreview v-if="preview" :report="preview" @close="preview = undefined" />
  </Teleport>
  <NativeReportOutput v-if="output" :report="output" @close="output = undefined" @saved="output = undefined; refresh()" />
  <NativeReportParameters v-if="parameters" :report="parameters" @close="parameters = undefined" @saved="parameters = undefined; refresh()" />
  <div :key="page" class="vm-scroll native-list">
    <div v-if="status === 'error'" class="vm-empty failed" role="alert">{{ t('Не удалось загрузить отчёты.') }}</div>
    <div v-else-if="status !== 'success'" class="vm-empty" role="status">{{ t('Загрузка…') }}</div>
    <div v-else-if="!data?.rows.length" class="vm-empty">{{ t('Нет данных') }}</div>
    <table v-else :aria-label="t(sent ? 'Отправленные отчёты' : 'Настроенные отчёты')">
      <thead><tr><th v-for="name in headings" :key="name">{{ t(name) }}</th></tr></thead>
      <tbody>
        <tr v-for="row in data.rows" :key="row.id">
          <td v-for="(value,i) in cells(row)" :key="i" :data-label="t(headings[i]!)">
            <button v-if="sent && i===0 && row.archived" class="action report-archive-open"
              :title="t('Открыть сохранённый отчёт')" @click="archive = row"><Search :size="13" />{{ value || row.id }}</button>
            <template v-else-if="i === 0 && !sent && (row.sendable || row.toggleable || row.previewable || row.hasOutput || row.editable || row.shareable || row.duplicable || row.deletable)">
              <form v-if="draft && draft.id === row.id" @submit.prevent="save" @keydown.esc="!saving && (draft = undefined)">
                <input v-model="draft.name" v-focus :disabled="saving" :aria-label="t('Описание')" maxlength="255" @input="warning = ''" />
                <button class="action primary" :disabled="saving" :aria-label="t('Сохранить')" :title="t('Сохранить')"><Check :size="14" /></button>
                <button type="button" class="action" :disabled="saving" :aria-label="t('Отмена')" :title="t('Отмена')" @click="draft = undefined"><X :size="14" /></button>
                <small v-if="warning" class="failed" role="alert">{{ t(warning) }}</small>
              </form>
              <span v-else class="title-cell">
                <span>{{ value ?? '—' }}</span>
                <button v-if="row.previewable" class="action report-preview" :disabled="creating || !!draft" :title="t('Предпросмотр отчёта')" :aria-label="t('Предпросмотр отчёта') + ' ' + (row.name || row.id)" @click="preview = row"><Search :size="13" /></button>
                <button v-if="row.sendable" class="action report-send" :disabled="creating || !!draft" :title="t('Отправить отчёт')" :aria-label="t('Отправить отчёт')+' '+(row.name || row.id)" @click="notice=''; running={row,action:'send'}"><Send :size="13" /></button>
                <button v-if="row.toggleable" class="action report-toggle" :disabled="creating || !!draft" :title="t(row.disabled ? 'Включить отчёт' : 'Отключить отчёт')" :aria-label="t(row.disabled ? 'Включить отчёт' : 'Отключить отчёт')+' '+(row.name || row.id)" @click="notice=''; running={row,action:row.disabled ? 'enable' : 'disable'}"><Power :size="13" /></button>
                <button v-if="row.editable" class="action" :disabled="creating || !!draft" :title="t('Изменить описание')" :aria-label="t('Изменить описание') + ' ' + (row.name || row.id)" @click="edit(row)"><Pencil :size="13" /></button>
                <button v-if="row.shareable" class="action" :disabled="creating || !!draft" :title="t('Права на отчёт')" :aria-label="t('Права на отчёт') + ' ' + (row.name || row.id)" @click="sharing = row"><Users :size="13" /></button>
                <button v-if="row.hasOutput" class="action report-output" :disabled="creating || !!draft" :title="t('Вывод отчёта')" :aria-label="t('Вывод отчёта') + ' ' + (row.name || row.id)" @click="created = false; output = row"><Mail :size="13" /></button>
                <button v-if="row.duplicable" class="action" :disabled="creating || !!draft" :title="t('Копировать отчёт')" :aria-label="t('Копировать отчёт') + ' ' + (row.name || row.id)" @click="created = false; copying = row"><Copy :size="13" /></button>
                <button v-if="row.deletable" class="action" :disabled="creating || !!draft" :title="t('Удалить отчёт')" :aria-label="t('Удалить отчёт') + ' ' + (row.name || row.id)" @click="created = false; removing = row"><Trash2 :size="13" /></button>
              </span>
            </template>
            <button v-else-if="!sent && headings[i] === 'Тип' && row.hasParameters" class="action report-parameters"
              :title="t('Параметры отчёта')" :aria-label="t('Параметры отчёта') + ' ' + (row.name || row.id)"
              :disabled="creating || !!draft" @click="created = false; parameters = row"><SlidersHorizontal :size="13" />{{ value }}</button>
            <button v-else-if="!sent && headings[i] === 'Период' && row.schedulable" class="action report-schedule"
              :title="t('Расписание и получатели')" :aria-label="t('Расписание и получатели') + ' ' + (row.name || row.id)"
              :disabled="creating || !!draft" @click="created = false; schedule = row"><CalendarClock :size="13" />{{ value ?? '—' }}</button>
            <button v-else-if="!sent && headings[i] === 'Доступ' && row.configurable" class="action report-settings"
              :title="t('Владелец и приватность')" :aria-label="t('Владелец и приватность') + ' ' + (row.name || row.id)"
              :disabled="creating || !!draft" @click="created = false; settings = row">{{ value }}<Pencil :size="12" /></button>
            <template v-else>{{ value ?? '—' }}</template>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.native-pages { font-size: 12px }
.native-pages nav { display: flex; align-items: center; gap: 6px }
.native-pages span { margin-right: auto; color: var(--ui-muted) }
.native-list { min-height: 150px }
.native-list td { white-space: normal; overflow-wrap: anywhere; max-width: 360px }
.native-list td:first-child { font-weight: 600 }
.title-cell, .native-list form { display: flex; align-items: center; gap: 4px; min-width: 0 }
.title-cell { flex-wrap: wrap }
.title-cell > span { min-width: 0 }
.native-list form { flex-wrap: wrap; width: 265px; max-width: 100% }
.native-list form input { flex: 1 1 0; min-width: 0; height: 26px; font: inherit; background: white; border: 1px solid var(--ui-line); padding: 2px 5px; border-radius: 3px }
.native-list form small { flex-basis: 100%; font-size: 11px }
.native-list .action { flex: none; padding: 3px 5px }
.report-settings { justify-self: end; white-space: nowrap }
.report-archive-open, .report-parameters, .report-schedule { justify-self: end; white-space: normal; height: auto }
.native-list .failed { color: #b82f43 }
@container (max-width: 890px) {
  .title-cell, .native-list form { justify-content: flex-end; justify-self: end }
  .native-list td[data-label] { max-width: none; grid-template-columns: 110px minmax(0, 1fr); text-align: right }
  .native-list td[data-label]::before { text-align: left }
}
@container (max-width: 375px) {
  .native-pages > span { flex-basis: 100% }
  .native-pages nav { margin-left: auto }
}
</style>
