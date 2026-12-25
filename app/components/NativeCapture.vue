<script setup lang="ts">
import { Plus,Pencil,RefreshCw,Trash2 } from '@lucide/vue'
import { ruleKinds,ruleLabels,type RuleKind } from '#shared/capture'
import { actionKeys,actionNames,actionLimits,actionLabel,ruleData,type RuleData,type RuleList,type StockChange } from '#shared/nativeCapture'
const { t }=useUiLanguage()
const state=shallowRef<RuleList>()
const busy=ref(false)
const error=ref('')
const message=ref('')
const skipped=ref<number[]>([])
const filter=ref<RuleKind>()
const dialog=ref(false)
const current=ref<number>()
const draft=ref<RuleData>()
const directions=['Обе стороны','Источник','Назначение']
const kinds=computed(()=>ruleKinds.filter(k=>state.value?.rights[k]))
const addable=computed(()=>kinds.value.filter(k=>state.value?.rights[k]?.add))
const shown=computed(()=>state.value?.rows.filter(r=>!filter.value||r.kind===filter.value)??[])
const rights=computed(()=>draft.value && state.value?.rights[draft.value.kind])
const sensorNames=computed(()=>new Map(state.value?.sensors.map(s=>[s.pk,'#'+s.id+' '+s.name])))
function empty(kind:RuleKind):RuleData {
  return {kind,value:'',header:'',mode:'strict',direction:0,enabled:true,sensorIds:[],note:'',
    actions:Object.fromEntries(actionKeys.map(k=>[k,null])) as RuleData['actions']}
}
function open(row?:RuleList['rows'][number]) {
  const kind=filter.value && addable.value.includes(filter.value)?filter.value:addable.value[0]
  if(!kind && !row?.data) return
  draft.value=row?.data?structuredClone(row.data):empty(kind!)
  current.value=row?.id
  dialog.value=true
  error.value=message.value=''
}
async function request(change?:StockChange) {
  if(busy.value) return
  busy.value=true
  skipped.value=[]
  error.value=message.value=''
  try {
    state.value=await $fetch<RuleList>('/api/capture',{method:change?'PUT':'GET',body:change,retry:0})
    dialog.value=false
    if(change?.action==='reload') {
      skipped.value=state.value.skippedSensors??[]
      if(skipped.value.length) error.value='Команду подтвердили только включённые сенсоры. Пропущены отключённые сенсоры или сенсоры с неверным адресом Manager.'
      else message.value='Все сенсоры подтвердили команду загрузки.'
    } else if(change) {
      message.value=state.value.reload?'Сохранено в БД. Для применения на сенсорах загрузите правила.':
        'Сохранено в БД. Попросите администратора загрузить правила на сенсоры.'
    }
  } catch(e) {
    const status=(e as {statusCode?:number}).statusCode
    error.value=status===403?'Недостаточно прав для этого изменения.':
      status===409?'Правила или сенсоры изменились либо условие повторяется. Обновите список.':
      status===422 && change?.action==='reload'?'Нет включённых сенсоров с корректным адресом Manager. Команда не отправлена.':
      change?.action==='reload'?'Не все сенсоры подтвердили загрузку. Проверьте подключения.':
      'Правила недоступны. Проверьте подключение к БД и настройки сенсора.'
  } finally {busy.value=false}
}
function save() {
  const parsed=ruleData.safeParse(draft.value)
  if(!parsed.success) {error.value='Проверьте условие и задайте хотя бы одно действие.';return}
  if(!state.value) return
  const data=parsed.data
  if(current.value && !data.sensorIds.length && state.value.rows.find(r=>r.id===current.value && r.kind===data.kind)?.data?.sensorIds.length &&
      !confirm(t('Применять правило ко всем сенсорам?'))) return
  if(filter.value) filter.value=data.kind
  void request({action:'save',revision:state.value.revision,id:current.value,data})
}
function remove(row:RuleList['rows'][number]) {
  if(state.value && row.data && confirm(t('Удалить правило?')+' '+t(ruleLabels[row.kind])+' #'+row.id+' · '+row.data.value))
    void request({action:'remove',kind:row.kind,id:row.id,revision:state.value.revision})
}
function reload() {
  if(state.value && confirm(t('Загрузить сохранённые правила на все включённые сенсоры? Это может изменить запись звонков.')))
    void request({action:'reload',revision:state.value.revision})
}
onMounted(()=>request())
</script>

<template>
  <main class="compact-ui vm-list native-capture">
    <header class="vm-bar">
      <h1>{{ t('Правила захвата') }}</h1>
      <button class="action push" :disabled="busy" @click="request()"><RefreshCw :size="14" />{{ t('Обновить') }}</button>
      <button v-if="state?.reload" class="action" :disabled="busy" @click="reload">{{ t('Загрузить на сенсоры') }}</button>
      <button v-if="addable.length" class="action primary" :disabled="busy" @click="open()"><Plus :size="14" />{{ t('Добавить') }}</button>
    </header>
    <div v-if="kinds.length" class="vm-bar">
      <button class="action" :class="{primary:!filter}" @click="filter=undefined">{{ t('Все') }} · {{ state?.rows.length }}</button>
      <button v-for="k in kinds" :key="k" class="action" :class="{primary:filter===k}" @click="filter=k">{{ t(ruleLabels[k]) }} · {{ state?.rows.filter(r=>r.kind===k).length }}</button>
    </div>
    <p v-if="!dialog && (error || message)" class="vm-bar" :class="{failed:error}" role="status">
      {{ t(error||message) }}
      <span v-if="skipped.length">{{ skipped.map(id=>'#'+id).join(', ') }}</span>
    </p>
    <div class="vm-scroll" :aria-busy="busy">
      <div v-if="!shown.length && !error" class="vm-empty">{{ t(busy?'Загрузка…':kinds.length?'Нет правил':'Таблицы правил недоступны для чтения.') }}</div>
      <table v-if="shown.length">
        <thead><tr><th>ID</th><th>{{ t('Условие') }}</th><th>{{ t('Статус') }}</th><th>{{ t('Сенсоры') }}</th>
          <th>{{ t('Параметры') }}</th><th>{{ t('Примечание') }}</th><th>{{ t('Действия') }}</th></tr></thead>
        <tbody>
          <tr v-for="r in shown" :key="r.kind+r.id">
            <td data-label="ID">{{ r.id }}</td>
            <template v-if="r.data">
              <td :data-label="t('Условие')"><div><small>{{ r.data.header||t(ruleLabels[r.kind]) }}</small> <b>{{ r.data.value }}</b>
                <small>{{ t(r.kind==='header'?r.data.mode==='prefix'?'Префикс':'Точное':directions[r.data.direction]!) }}</small></div></td>
              <td :data-label="t('Статус')"><span class="vm-state" :class="{online:r.data.enabled}">{{ t(r.data.enabled?'Вкл.':'Выкл.') }}</span></td>
              <td :data-label="t('Сенсоры')">{{ r.data.sensorIds.map(pk=>sensorNames.get(pk)).join(', ') || t('Все сенсоры') }}</td>
              <td :data-label="t('Параметры')"><div><template v-for="k in actionKeys" :key="k"><span v-if="r.data.actions[k]!==null" class="opt">{{ t(actionNames[k]) }} · {{ t(actionLabel(k,r.data.actions[k])) }}</span></template></div></td>
              <td :data-label="t('Примечание')">{{ r.data.note||'—' }}</td>
              <td :data-label="t('Действия')"><div class="tools">
                <button v-if="state?.rights[r.kind]?.edit" class="action" :aria-label="t('Изменить')" :disabled="busy" @click="open(r)"><Pencil :size="14"/></button>
                <button v-if="state?.rights[r.kind]?.remove" class="action failed" :aria-label="t('Удалить')" :disabled="busy" @click="remove(r)"><Trash2 :size="14"/></button>
                <span v-if="!state?.rights[r.kind]?.edit && !state?.rights[r.kind]?.remove">{{ t('Только чтение') }}</span>
              </div></td>
            </template>
            <td v-else colspan="6" class="protected">{{ t(ruleLabels[r.kind]) }} · {{ t('Неподдерживаемое правило или привязка. Запись защищена.') }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <Dialog v-model:visible="dialog" modal class="compact-ui vm-dialog" :style="{width:'620px',maxWidth:'96vw'}"
            :header="t(current?'Изменить правило':'Новое правило')" :closable="!busy" :close-on-escape="!busy">
      <form v-if="draft" class="rule" @submit.prevent="save">
        <fieldset :disabled="busy">
          <div class="fields">
            <label>{{ t('Условие') }}<select class="control" :value="draft.kind" :disabled="!!current"
              @change="draft=empty(($event.target as HTMLSelectElement).value as RuleKind)">
              <option v-for="k in current?[draft.kind]:addable" :key="k" :value="k">{{ t(ruleLabels[k]) }}</option></select></label>
            <label v-if="draft.kind==='header'">{{ t('Заголовок SIP') }}<input v-model.trim="draft.header" required maxlength="63" class="control"></label>
            <label>{{ t('Значение') }}<input v-model.trim="draft.value" required maxlength="128" class="control"></label>
            <label v-if="draft.kind==='header'">{{ t('Совпадение') }}<select v-model="draft.mode" class="control">
              <option value="strict">{{ t('Точное') }}</option><option value="prefix">{{ t('Префикс') }}</option></select></label>
            <label v-else>{{ t('Направление') }}<select v-model="draft.direction" class="control"><option v-for="(label,i) in directions" :key="i" :value="i">{{ t(label) }}</option></select></label>
          </div>
          <label><input v-model="draft.enabled" type="checkbox"> {{ t('Правило включено') }}</label>
          <div class="links">
            <strong>{{ t('Сенсоры') }} · {{ draft.sensorIds.length||t('Все сенсоры') }}</strong>
            <label v-for="s in state?.sensors" :key="s.pk"><input v-model="draft.sensorIds" type="checkbox" :value="s.pk"
              :disabled="!!current && !rights?.bindings"> #{{ s.id }} {{ s.name }}</label>
          </div>
          <div class="fields">
            <label v-for="k in rights?.keys" :key="k">{{ t(actionNames[k]) }}
              <select v-model="draft.actions[k]" class="control">
                <option :value="null">{{ t('Глобальная настройка') }}</option>
                <option v-for="n in actionLimits[k]+1" :key="n" :value="n-1">{{ t(actionLabel(k,n-1)) }}</option>
              </select>
            </label>
          </div>
          <label class="note">{{ t('Примечание') }}<input v-model="draft.note" maxlength="1024" class="control"></label>
        </fieldset>
        <p v-if="draft.actions.skip===1" class="failed">{{ t('При пропуске звонка CDR и файлы не сохраняются.') }}</p>
        <p v-if="error" class="failed" role="alert">{{ t(error) }}</p>
        <footer class="vm-bar"><button type="button" class="action push" :disabled="busy" @click="dialog=false">{{ t('Отмена') }}</button>
          <button class="action primary" :disabled="busy">{{ t('Сохранить') }}</button></footer>
      </form>
    </Dialog>
  </main>
</template>

<style scoped>
.push { margin-left:auto }
p.vm-bar { max-height:25vh; overflow:auto; overflow-wrap:anywhere; margin:0 }
table { width:100% }
td { white-space:normal; overflow-wrap:anywhere; max-width:320px }
td small { display:block; color:var(--ui-muted) }
.opt { display:inline-block; margin-right:10px }
.tools,footer { display:flex; align-items:center; gap:5px }
.rule { display:grid; grid-template-columns:minmax(0,1fr); gap:6px; padding:6px 12px 10px; font-size:12px }
footer { position:sticky; bottom:0; background:white; padding:7px 0; border-top:1px solid var(--ui-line) }
.rule input[type="checkbox"] { accent-color:#215cd9; vertical-align:middle }
.rule label { font-weight:500 }
fieldset { min-width:0; border:0; margin:0; padding:0 }
.fields { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(158px,100%),1fr)); gap:5px 10px; margin:6px 0 }
.fields label,.note { display:grid; gap:2px; min-width:0 }
.control { min-width:0; width:100% }
.links { display:flex; flex-wrap:wrap; gap:6px 12px; max-height:96px; overflow:auto; overflow-wrap:anywhere; padding:6px 0 }
@container(max-width:890px){td {max-width:none} td.protected {grid-column:1/-1} .tools .action {width:36px} }
@media(max-width:480px){ .rule {padding:4px 8px} .control {height:34px} .fields {gap:6px} }
</style>
