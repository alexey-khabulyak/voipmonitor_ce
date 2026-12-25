<script setup lang="ts">
import { Plus, RefreshCw, Pencil, Server, ShieldCheck, Trash2 } from '@lucide/vue'

import type { SensorSnapshot, SensorStatus } from '#shared/sensor-status'

const { t,locale } = useUiLanguage()
useHead(() => ({ title: t('Сенсоры · VoIPmonitor') }))
const { formatTime, zoneLabel } = useTimeZone()
const { identity }=useAccess()
const visible = ref(false)
const data=shallowRef<SensorSnapshot>()
const error=ref(false)
const busy=ref(false)
const auto=ref(true)
const live=computed(()=>auto.value && !visible.value)
const stale=ref(false)
let expiry:ReturnType<typeof setTimeout>
let timer:ReturnType<typeof setTimeout>
let request:AbortController|undefined
let fallback=false

function receive(snapshot:SensorSnapshot) {
  if (data.value && snapshot.updated<data.value.updated) return false
  data.value=snapshot
  error.value=false
  stale.value=false
  clearTimeout(expiry)
  expiry=setTimeout(()=>{ stale.value=true },25000)
  return true
}
function schedule(delay:number) {
  clearTimeout(timer)
  if (live.value) timer=setTimeout(disconnected,delay)
}
function disconnected() {
  if (!live.value || request) return
  fallback=true
  void refresh(true)
}
async function refresh(background=false) {
  if (busy.value) return
  clearTimeout(timer)
  request?.abort()
  const controller=new AbortController()
  request=controller
  const deadline=setTimeout(()=>controller.abort(),20000)
  busy.value=!background
  try {
    const snapshot=await $fetch<SensorSnapshot>('/api/sensors/status',{retry:0,signal:controller.signal})
    if (request===controller) receive(snapshot)
  } catch {
    if (request===controller) { error.value=true; stale.value=true }
  } finally {
    clearTimeout(deadline)
    if (request===controller) {
      request=undefined
      busy.value=false
      schedule(fallback?10000:20000)
    }
  }
}
function stopPolling() {
  clearTimeout(timer)
  request?.abort()
  request=undefined
  busy.value=false
  fallback=false
}
watch(live,enabled=>{
  if (enabled) schedule(data.value?20000:10000)
  else stopPolling()
},{immediate:true,flush:'sync'})
useLiveChannel('sensors.status',live,update=>{
  // Socket retries can fire every second. Start HTTP once per outage.
  if (!update?.snapshot) {
    if (!fallback) disconnected()
    return
  }
  if (receive(update.snapshot)) {
    // A delayed fallback must not overwrite live data or mark it offline.
    // Leave explicit checks (including the one after saving) in progress.
    if (!busy.value && request) {
      request.abort()
      request=undefined
    }
    fallback=false
    schedule(20000)
  }
})
onBeforeUnmount(()=>{ stopPolling(); clearTimeout(expiry) })
const integer=computed(()=>new Intl.NumberFormat(locale.value))
const decimal=computed(()=>new Intl.NumberFormat(locale.value,{minimumFractionDigits:1,maximumFractionDigits:2}))
const number=(n?:number|null)=>n==null?'—':integer.value.format(n)
const rate=(n?:number|null)=>n==null?'—':decimal.value.format(n)
const connection = useState<string>('connection')
function allowed(action:'edit'|'remove'|'add') {
  return !!data.value?.native && (!!identity.value?.grants.includes('users') && identity.value.grants.includes('groups') && data.value.native[action])
}
const online = computed(() => data.value?.sensors.filter(item => item.version).length ?? 0)
const enabled = computed(() => data.value?.sensors.filter(item => item.enabled).length ?? 0)
watchEffect(() => {
  connection.value = !live.value && !error.value ? 'Пауза' : error.value || stale.value ? 'Ошибка связи' : !data.value ? 'Подключение'
    : !enabled.value ? 'Нет активных' : online.value === enabled.value ? 'Сенсоры на связи' : 'Есть отключения'
})
const empty = () => ({ id: 1, name: '', host: '', port: 5029, enabled: true })
type Sensor = ReturnType<typeof empty>
function settings({ id, name, host, port, enabled }: Sensor) {
  return { id, name, host, port, enabled }
}
const draft = ref(empty())
const editing = ref<number>()
let originalSensor:Sensor|undefined
const removing = ref(false)
const notice = ref('')
const saving = ref(false)
function open(item?: Sensor, remove = false) {
  draft.value = item ? settings(item) : { ...empty(), id: Math.max(0, ...data.value!.sensors.map(s => s.id)) + 1 }
  if(data.value?.native?.canDisable===false) draft.value.enabled=true
  originalSensor=item?settings(item):undefined
  editing.value = item?.id
  removing.value = remove
  notice.value = ''
  visible.value = true
}
async function submit() {
  if (!data.value || saving.value || busy.value) return
  if(editing.value!==undefined) {
    const current=data.value.sensors.find(row=>row.id===editing.value)
    if(!current) { notice.value='Запись удалена. Черновик остался в форме.'; return }
    if(JSON.stringify(settings(current))!==JSON.stringify(originalSensor)) {
      if(!window.confirm(t('Эта запись изменилась в другой вкладке. Сохранить черновик в форме для повторной записи поверх новой версии?'))) return
      originalSensor=settings(current)
      notice.value='Список обновлён. Черновик остался в форме. Проверьте его и повторите сохранение.'
      return
    }
  }
  const sensors = data.value.sensors.filter(s => s.id !== editing.value).map(settings)
  if (!removing.value) sensors.push(settings(draft.value))
  sensors.sort((a,b) => a.id - b.id)
  saving.value = true
  notice.value = ''
  try {
    await $fetch('/api/sensors', { method: 'PUT',
      body: { revision: data.value.revision, sensors } })
    visible.value = false
    await refresh()
  } catch (e) {
    const status = (e as {statusCode?: number}).statusCode
    if(status===409) {
      const previous=data.value.revision
      await refresh()
      if(previous!==data.value.revision) {
        notice.value='Список обновлён. Черновик остался в форме. Проверьте его и повторите сохранение.'
        return
      }
    }
    notice.value = status === 403 ? 'Недостаточно прав для изменения сенсоров.'
      : status === 422 ? 'Не удалось прочитать или создать ключ Manager. Проверьте запись manager_key в таблице system и права MySQL.'
      : status === 409 ? 'Список изменился или сенсор используется. Проверьте связи и обновите список.'
      : status === 400 ? 'Проверьте имя, IPv4 или DNS-имя и уникальность ID и адреса с портом.'
      : 'Не удалось сохранить изменения.'
  } finally { saving.value = false }
}
</script>

<template>
  <main class="compact-ui vm-list sensors">
    <header class="vm-bar">
      <h1>{{ t('Сенсоры') }}</h1>
      <span class="summary">{{ t('Manager API · Доступно') }} <b>{{ online }}</b> {{ t('из') }} {{ enabled }} {{ t('включённых') }}</span>
      <span v-if="stale && data && (live || error)" class="failed" role="status">{{ t('Данные устарели') }}</span>
      <span v-if="data" class="updated">{{ t('Проверено в') }} {{ formatTime(data.updated) }} {{ zoneLabel }}</span>
      <label class="auto" :title="t('Обновлять через WebSocket, при разрыве — по HTTP каждые 10 секунд')">
        <input v-model="auto" type="checkbox" class="accent-blue-600"> {{ t('Автообновление') }}
      </label>
      <button class="action check" :disabled="busy" @click="refresh()">
        <RefreshCw :size="14" :class="{ 'animate-spin': busy }" /> {{ t('Проверить') }}
      </button>
      <button v-if="allowed('add')" class="action primary" :disabled="!data || error || busy" @click="open()"><Plus :size="14" /> {{ t('Добавить') }}</button>
    </header>
    <div v-if="data?.native && !allowed('edit') && !allowed('add') && !allowed('remove')" class="vm-bar">{{ t('Только чтение') }}</div>
    <div v-if="data?.native?.skipped" class="vm-bar warn">{{ t('Без номера сенсора') }} · {{ data.native.skipped }}</div>
    <div class="vm-scroll" :aria-busy="busy">
      <div v-if="!data?.sensors.length" class="vm-empty" role="status">
        <Server :size="20" :class="{ failed: error }" />
        <p>{{ error ? t('Не удалось загрузить список сенсоров.') : busy || !data ? t('Проверяем связь…') : t('Добавьте первый сенсор.') }}</p>
      </div>
      <table v-else :class="{ stale }" :aria-label="t('Подключения')">
        <thead><tr>
          <th class="id">ID</th><th>{{ t('Название') }}</th><th class="manager">Manager API</th><th class="state">{{ t('Статус') }}</th>
          <th>{{ t('Версия') }}</th><th class="latency">{{ t('Отклик') }}</th><th class="seen">{{ t('Последний ответ') }}</th><th class="actions">{{ t('Действия') }}</th>
        </tr></thead>
        <tbody v-for="s in data.sensors" :key="s.id">
          <tr>
            <td data-label="ID">{{ s.id }}</td>
            <td class="vm-name" :title="s.name">{{ s.name }}</td>
            <td data-label="Manager API" :title="s.host+':'+s.port">{{ s.host }}:{{ s.port }}</td>
            <td class="vm-status">
              <span class="vm-state" :class="{ online: s.enabled && s.version, offline: s.enabled && !s.version }">
                {{ !s.enabled ? t('Отключён') : s.version ? t('На связи') : t('Нет связи') }}
              </span>
            </td>
            <td :data-label="t('Версия')" :title="s.version || undefined">{{ s.version || '—' }}</td>
            <td :data-label="t('Отклик')">{{ s.latency == null ? '—' : s.latency + ' ' + t('мс') }}</td>
            <td :data-label="t('Последний ответ')" :title="s.lastSeen ? formatTime(s.lastSeen,true)+' '+zoneLabel : undefined">
              {{ s.lastSeen ? formatTime(s.lastSeen,true)+' '+zoneLabel : '—' }}
            </td>
            <td class="actions">
              <button v-if="allowed('edit')" :disabled="busy" :title="t('Изменить') + ' ' + s.name" @click="open(s)"><Pencil :size="13" /> {{ t('Изменить') }}</button>
              <button v-if="allowed('remove')" :disabled="busy" class="failed" :aria-label="t('Удалить') + ' ' + s.name" :title="t('Удалить') + ' ' + s.name"
                      @click="open(s, true)"><Trash2 :size="14" /></button>
            </td>
          </tr>
          <tr v-if="s.enabled" class="details">
            <td colspan="8">
              <dl class="metrics">
                <div :title="t('Новые вызовы в секунду за интервал сенсора, с округлением вниз')">
                  <dt>CPS</dt><dd>{{ number(s.metrics?.cps) }}</dd>
                </div>
                <div :title="t('Соединённые плечи по данным Live Calls')">
                  <dt>{{ t('В разговоре') }}</dt><dd>{{ number(s.connected) }}</dd>
                </div>
                <div><dt>{{ t('Вход / выход, Мбит/с') }}</dt>
                  <dd>{{ rate(s.metrics?.incoming) }} / {{ rate(s.metrics?.outgoing) }}</dd>
                </div>
                <div :title="t('Число случаев потери пакетов при захвате по счётчику сенсора')">
                  <dt>{{ t('Случаи потерь') }}</dt><dd :class="{ failed: s.metrics?.drops }">{{ number(s.metrics?.drops) }}</dd>
                </div>
                <div><dt>{{ t('Очередь SQL') }}{{ s.metrics?.queue ? ', '+t(s.metrics.queue.unit==='files'?'файлов':'строк') : '' }}</dt>
                  <dd>{{ number(s.metrics?.queue?.count) }}</dd>
                </div>
              </dl>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <footer class="vm-bar">
      <ShieldCheck :size="15" /> {{ t('Соединения защищены AES. Изменения сохраняются в общей таблице сенсоров.') }}
    </footer>
    <Dialog v-model:visible="visible" modal class="compact-ui vm-dialog" :draggable="false"
            :header="removing ? t('Удалить сенсор') : editing ? t('Изменить сенсор') : t('Добавить сенсор')"
            :style="{ width: '420px' }" :pt="{ mask: { class: 'vm-mask' } }"
            :closable="!saving" :close-on-escape="!saving"
            :close-button-props="{ 'aria-label': t('Закрыть'), severity: 'secondary', text: true }">
      <form class="editor" @submit.prevent="submit">
        <p v-if="removing">{{ t('Удалить') }} <strong>{{ draft.name }}</strong> {{ t('из общей таблицы сенсоров? Журнал останется в БД.') }}</p>
        <template v-else>
          <fieldset :disabled="saving">
            <label>{{ t('Название') }}<input v-model.trim="draft.name" class="control" required maxlength="64"></label>
            <label>ID<input v-model.number="draft.id" type="number" class="control" min="1" max="65535" required :disabled="!!editing"></label>
            <label>{{ t('IPv4 или DNS-имя') }}<input v-model.trim="draft.host" class="control" required maxlength="253" placeholder="192.0.2.10"></label>
            <label>{{ t('Порт') }}<input v-model.number="draft.port" type="number" class="control" min="1" max="65535" required></label>
          </fieldset>
          <label v-if="data?.native?.canDisable!==false" class="enable"><input v-model="draft.enabled" type="checkbox" class="accent-blue-600" :disabled="saving"> {{ t('Сенсор включён') }}</label>
          <p class="hint">{{ t('Укажите id_sensor из voipmonitor.conf и адрес Manager, доступный серверу WebUI.') }}</p>
          <p v-if="data?.native && draft.enabled" class="hint">{{ t('Если в базе нет общего ключа Manager, WebUI создаст его при сохранении.') }}</p>
        </template>
        <p v-if="notice" role="alert" class="failed">{{ t(notice) }}</p>
        <div class="buttons">
          <button type="button" class="action" :disabled="saving" @click="visible=false">{{ t('Отмена') }}</button>
          <button class="action primary" :class="{ danger: removing }" :disabled="saving">{{ removing ? t('Удалить') : t('Сохранить') }}</button>
        </div>
      </form>
    </Dialog>
  </main>
</template>

<style scoped>
.summary b { color: #17243b }
.updated { overflow-wrap: anywhere }
.auto { display:flex; align-items:center; gap:5px; cursor:pointer; margin-left:auto }
.stale .metrics, .stale .vm-state.online { color:var(--ui-muted) }
.sensors .details td { padding:0; background:#f7f9fc; white-space:normal }
.metrics { display:grid; grid-template-columns: .65fr .95fr 1.4fr 1fr 1.15fr; padding:4px 0; font-variant-numeric:tabular-nums }
.metrics div { padding:0 8px; overflow-wrap:anywhere }
.metrics div + div { border-left:1px solid var(--ui-line) }
.metrics dt { color:var(--ui-muted) }
.metrics dd { font-weight:600 }
@container (min-width: 891px) {
  .seen { width: 184px }
  .sensors .id { width:56px }
  .sensors .latency { width:78px }
  .sensors .state { width:110px }
  .manager { width:166px }
}
@container (max-width: 890px) {
  .sensors .details { display:block; padding:0 }
  .sensors .details td { display:block }
  .metrics { grid-template-columns:repeat(3,minmax(0,1fr)); row-gap:6px }
  .metrics div:nth-child(4) { border-left:0 }
}
@container (max-width: 550px) {
  .metrics { grid-template-columns:repeat(2,minmax(0,1fr)) }
  .metrics div:nth-child(odd) { border-left:0 }
  .metrics div:nth-child(even) { border-left:1px solid var(--ui-line) }
  .auto { order:3; margin-left:0 }
  .check { margin-left:auto }
}
.vm-name { font-weight: 600 }
.actions { text-align: right }
td.actions { padding-block: 1px }
.actions button { display: inline-flex; align-items: center; justify-content: center; gap: 5px; padding: 0 7px; height: 25px; border-radius: 3px; vertical-align: middle }
.actions button:hover { background: #e0edff }
.actions button.failed:hover { background: #ffe8ec }
.actions button:focus-visible { outline-offset: -2px }
footer.vm-bar { border-top: 1px solid var(--ui-line); border-bottom: 0; background: var(--ui-toolbar); flex-wrap: nowrap; gap: 6px }
footer svg { flex: none }
.editor { display: grid; padding: 10px 12px; gap: 9px; overflow-wrap: anywhere }
.editor fieldset { display: grid; grid-template-columns: minmax(0, 1fr) 92px; gap: 8px; min-width: 0 }
.editor label { display: grid; font-size: 12px; gap: 3px; min-width: 0 }
.editor label.enable { display: flex; align-items: center; gap: 6px; cursor: pointer }
.editor input:disabled { background: var(--ui-toolbar); color: var(--ui-muted) }
.editor .hint { color: var(--ui-muted); font-size: 12px }
.buttons { display: flex; gap: 5px; justify-content: flex-end; border-top: 1px solid var(--ui-line); padding-top: 9px }
.buttons .danger { background: #b7233e; border-color: #b7233e }
.buttons .danger:hover:not(:disabled) { background: #971b32 }
@container (min-width: 891px) {
  .actions { width: 150px }
}
@container (max-width: 890px) {
  td.actions { grid-column: 1 / -1 }
  .actions button { height: 34px; min-width: 34px }
  .updated { order: 2; width: 100% }
}
@container (max-width: 620px) {
  .summary { order: 1; width: 100% }
  .sensors .action { padding-inline: 5px }
}
@media (max-width: 690px) {
  .editor .control { height: 34px }
}
</style>
