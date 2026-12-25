<script setup lang="ts">
const { formatTime, zoneLabel } = useTimeZone()
import { Bell,History,Plus,RefreshCw } from '@lucide/vue'
import { alertKinds, alertCondition, guiAlert, type AlertCommand, type AlertResponse, type GuiAlert,
  type GuiAlertRow, type GuiAlertState } from '#shared/nativeAlerts'

const {identity}=useAccess()
const {t}=useUiLanguage()
const rights=computed(()=>identity.value?.nativeActions)
const issues={partial:'Часть адресов исключена',unsupported:'Условие пока не поддерживается',smtp:'Почта не настроена',recipients:'Проверьте получателей'}
const sent=ref(!rights.value?.alertEdit)
const page=ref<GuiAlertState>()
const busy=ref(false),error=ref(''),notice=ref('')
const selected=ref<GuiAlertRow>()
const draft=ref<GuiAlert>()
const visible=ref(false),body=ref(''),title=ref('')
const status={accepted:'Принято SMTP',partial:'Принято не всеми получателями',unknown:'Результат неизвестен',
  failed:'Ошибка отправки',unarchived:'Письмо принято, запись истории не удалась'}
const connection=useState<string>('connection')
const controller=new AbortController()
const signal=controller.signal
onBeforeUnmount(()=>controller.abort())

async function load() {
  page.value=await $fetch<GuiAlertState>('/api/native-alerts',{signal,retry:0})
  connection.value='БД на связи'
}
async function run(cmd?:AlertCommand) {
  if(busy.value) return
  busy.value=true
  error.value=notice.value=''
  try {
    if(cmd) {
      const result=await $fetch<AlertResponse>('/api/native-alerts',{method:'PUT',body:cmd,retry:0,signal})
      if(result.text) {
        view(t('Пробная проверка'),result.text)
        return
      }
      visible.value=false
      notice.value=result.status ? status[result.status] : 'Готово'
    }
    await load()
  } catch(e) {
    if(signal.aborted) return
    const code=(e as {statusCode?:number}).statusCode
    error.value=code===409 ? 'Обновите список и проверьте получателей' : code===403 ? 'Нет доступа' :
      cmd?.action==='send' ? 'Результат неизвестен' : 'Не удалось загрузить или изменить оповещения'
  } finally {busy.value=false}
}
onMounted(()=>run())
function view(heading:string,text:string) {
  title.value=heading
  body.value=text
  draft.value=undefined
  visible.value=true
}
function edit(row?:GuiAlertRow) {
  selected.value=row
  error.value=notice.value=''
  draft.value=row?.rule ? {...row.rule,addresses:[...row.rule.addresses]} : {
    name:'',kind:2,code:'503',every:5,delay:5,threshold:0,minCalls:0,connected:false,basis:'calldate',
    group:null,addresses:[],private:true,disabled:true,
  }
  title.value=t(row ? 'Изменить правило' : 'Новое правило')
  visible.value=true
}
function save() {
  const parsed=guiAlert.safeParse(draft.value)
  if(!parsed.success) { error.value='Проверьте параметры правила';return }
  const row=selected.value
  void run(row ? {action:'edit',id:row.id,version:row.version,rule:parsed.data} : {action:'create',rule:parsed.data})
}
function act(row:GuiAlertRow,action:'preview'|'delete'|'purge'|'send') {
  if(action!=='preview' && !confirm(row.name+'\n'+t({
    send:'Отправить сейчас независимо от порога?',delete:'Удалить отключённое правило?',purge:'Удалить всю историю отправок этого правила?',
  }[action]))) return
  void run({action,id:row.id,version:row.version})
}
function kindName(kind:number) { return kind===1?'RTP':t(alertKinds[kind as keyof typeof alertKinds] || '#'+kind) }
</script>

<template>
  <section class="compact-ui vm-list">
    <header class="vm-bar">
      <h1>{{ t('Оповещения') }}</h1>
      <button v-if="rights?.alertEdit" class="action" :class="{primary:!sent}" :aria-pressed="!sent" @click="sent=false">
        <Bell :size="14"/>{{ t('Правила') }} · {{ page?.rules.length ?? '—' }}</button>
      <button v-if="rights?.alertSent" class="action" :class="{primary:sent}" :aria-pressed="sent" @click="sent=true">
        <History :size="14"/>{{ t('Отправленные') }} · {{ page?.history.length ?? '—' }}</button>
      <button class="action push" :disabled="busy" @click="run()"><RefreshCw :size="14"/>{{ t('Обновить') }}</button>
      <button v-if="!sent" class="action primary" :disabled="busy || !page" @click="edit()"><Plus :size="14"/>{{ t('Новое правило') }}</button>
    </header>
    <div v-if="(error || notice) && !visible" class="vm-bar" role="status">{{ t(error||notice) }}</div>
    <div class="vm-scroll">
      <div v-if="!(sent ? page?.history.length : page?.rules.length)" class="vm-empty">
        <h2>{{ t(busy?'Загрузка…':sent?'Событий пока нет':'Правил пока нет') }}</h2>
      </div>
      <table v-else-if="sent">
        <thead><tr><th>{{ t('Название') }}</th><th>{{ t('Время') }} {{ zoneLabel }}</th><th>{{ t('Получатели') }}</th>
          <th>{{ t('Тема') }}</th><th style="width:120px">{{ t('Действия') }}</th></tr></thead>
        <tbody><tr v-for="item in page?.history" :key="item.id">
          <td class="vm-name">{{ item.name }}</td><td :data-label="t('Время')+' '+zoneLabel">{{ formatTime(item.time,true) }}</td>
          <td :title="item.to" :data-label="t('Получатели')">{{ item.to }}</td>
          <td :title="item.subject" :data-label="t('Тема')">{{ item.subject }}</td>
          <td class="vm-status"><button class="action" @click="view(item.subject,item.body)">{{ t('Открыть') }}</button></td>
        </tr></tbody>
      </table>
      <table v-else>
        <thead><tr><th>{{ t('Название') }}</th><th style="width:110px">{{ t('Статус') }}</th><th>{{ t('Условие') }}</th>
          <th style="width:145px">{{ t('Проверка') }} {{ zoneLabel }}</th><th style="width:38%">{{ t('Действия') }}</th></tr></thead>
        <tbody><tr v-for="row in page?.rules" :key="row.id">
          <td class="vm-name" :title="row.name">{{ row.name }}</td>
          <td class="vm-status"><span class="vm-state" :class="{online:!row.disabled && !row.issue,failed:!row.disabled && row.issue}">
            {{ t(row.disabled?'Отключено':row.issue==='partial'?'Часть адресов исключена':row.issue?'Не выполняется':'Включено') }}</span></td>
          <td :data-label="t('Условие')">{{ kindName(row.kind) }} {{ row.rule ? alertCondition(row.rule) : '' }}
            <small v-if="row.filtered"> · {{ t('С фильтром или группировкой') }}</small>
            <div v-if="row.issue && row.issue!=='partial' && (!row.disabled || row.issue==='unsupported')" class="failed">{{ t(issues[row.issue]) }}</div>
          </td>
          <td :data-label="t('Проверка')+' '+zoneLabel">{{ row.last?formatTime(row.last,true):'—' }}</td>
          <td class="commands"><div v-if="row.editable" class="actions">
            <button v-if="row.kind!==1" class="action" :disabled="busy" @click="edit(row)">{{ t('Изменить') }}</button>
            <button class="action" :disabled="busy" @click="act(row,'preview')">{{ t('Проверить') }}</button>
            <button class="action" :disabled="busy || !row.ready" @click="act(row,'send')">{{ t('Отправить') }}</button>
            <button v-if="row.canDelete" class="action" :disabled="busy" @click="act(row,'delete')">{{ t('Удалить') }}</button>
            <button v-if="row.canPurge" class="action" :disabled="busy" @click="act(row,'purge')">{{ t('Очистить историю') }}</button>
          </div><span v-else>{{ t('Только чтение') }}</span></td>
        </tr></tbody>
      </table>
    </div>
    <Dialog v-model:visible="visible" modal class="compact-ui vm-dialog" :header="title" :closable="!busy" :close-on-escape="!busy"
      :draggable="false" :pt="{mask:{class:'vm-mask'}}" :style="{width:'520px',maxWidth:'96vw'}">
      <form v-if="draft" @submit.prevent="save">
        <label class="wide">{{ t('Название') }}<input v-model="draft.name" required maxlength="128" class="control"></label>
        <label>{{ t('Тип') }}<select v-model="draft.kind" :disabled="!!selected" class="control">
          <option v-for="(label,k) in alertKinds" :key="k" :value="Number(k)">{{ t(label) }}</option></select></label>
        <label>{{ t(draft.kind===15?'Без звонков, мин':'Порог') }}
          <input v-model.number="draft.threshold" type="number" :min="draft.kind===15?1:0" :max="draft.kind===7?100:draft.kind===15?1440:1000000" required class="control"></label>
        <label v-if="draft.kind===2">{{ t('Ответ SIP') }}<input v-model.trim="draft.code" class="control" required maxlength="255" placeholder="503, 5XX, !200"
          pattern="\s*!?[1-6](XX|\d\d)?([\s,]+!?[1-6](XX|\d\d)?){0,11}\s*" :title="t('Код 481, класс 4 или 4XX, исключение !200. Несколько значений через запятую или пробел.')"></label>
        <label v-if="draft.kind===15" class="check"><input v-model="draft.connected" type="checkbox">{{ t('Только с ответом') }}</label>
        <template v-if="[7,16,54].includes(draft.kind)">
          <label>{{ t('Число CDR больше') }}<input v-model.number="draft.minCalls" type="number" min="0" required class="control"></label>
          <label>{{ t('Время') }}<select v-model="draft.basis" class="control"><option value="calldate">{{ t('Начало звонка') }}</option><option value="callend">{{ t('Конец звонка') }}</option></select></label>
        </template>
        <label>{{ t('Каждые, мин') }}<input v-model.number="draft.every" type="number" min="1" max="1440" required class="control"></label>
        <label>{{ t('Задержка, мин') }}<input v-model.number="draft.delay" type="number" min="0" max="1440" required class="control"></label>
        <label class="wide">{{ t('Группа получателей') }}<select v-model="draft.group" class="control"><option :value="null">—</option>
          <option v-for="g in page?.groups" :key="g.id" :value="g.id">{{ g.name }}</option></select></label>
        <div class="wide">{{ t('Получатели') }}
          <label v-for="address in page?.allowed" :key="address" class="check"><input v-model="draft.addresses" type="checkbox" :value="address">{{ address }}</label>
          <span v-if="!page?.allowed.length"> · {{ t('Почта недоступна') }}</span>
          <label v-for="address in draft.addresses.filter(a=>!page?.allowed.includes(a))" :key="address" class="check">
            <input v-model="draft.addresses" type="checkbox" :value="address">{{ address }} · {{ t('Нет доступа') }}</label>
        </div>
        <label class="check"><input v-model="draft.private" type="checkbox" :disabled="rights?.privateAlerts">{{ t('Личное') }}</label>
        <label class="check"><input v-model="draft.disabled" type="checkbox" :disabled="!selected">{{ t('Отключено') }}</label>
        <div v-if="error" class="wide" role="alert">{{ t(error) }}</div>
        <div class="wide actions"><span>{{ kindName(draft.kind) }} {{ alertCondition(draft) }}</span>
          <button type="button" class="action push" :disabled="busy" @click="visible=false">{{ t('Отмена') }}</button>
          <button class="action primary" :disabled="busy">{{ t('Сохранить') }}</button></div>
      </form>
      <pre v-else>{{ body }}</pre>
    </Dialog>
  </section>
</template>

<style scoped>
.push { margin-left:auto }
.commands { grid-column:1/-1 }
.actions,.check { display:flex; flex-wrap:wrap; gap:4px; align-items:center }
form { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(185px,100%),1fr)); gap:8px; padding:10px; overflow-wrap:anywhere }
.wide { grid-column:1/-1 }
label:not(.check) { display:grid; gap:3px; min-width:0 }
.check { margin-block:3px }
.control { min-width:0; width:100% }
pre { white-space:pre-wrap; overflow-wrap:anywhere; padding:10px; max-height:70vh; overflow:auto }
[role=alert] { color:#bb3447 }
</style>
