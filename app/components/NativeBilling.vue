<script setup lang="ts">
import { ChevronLeft,ChevronRight,Plus,RefreshCw } from '@lucide/vue'
import { billingForms,billingNames,billingKinds,type BillingKind,type BillingCommand,type BillingEntry,
  type BillingData,type NativeBillingPage,type RateResult } from '#shared/nativeBilling'
import { callFragment } from '#shared/cdrLinks'

const {identity}=useAccess()
const {t}=useUiLanguage()
const connection=useState<string>('connection')
const page=ref(1),hours=ref(24),prices=ref(false)
const state=shallowRef<NativeBillingPage>()
const kind=ref<BillingKind>('billing')
const visible=ref(false),draft=ref<BillingData>({}),editing=ref<number>()
const busy=ref(false),message=ref(''),filter=ref('')
const selected=ref<string[]>([])
const rights=computed(()=>state.value?.rights[kind.value])
const records=computed(()=>state.value?.entries.filter(r=>r.kind===kind.value &&
  (r.title+' '+Object.values(r.values??{}).join(' ')).toLowerCase().includes(filter.value.trim().toLowerCase()))||[])
const fields=computed(()=>Object.keys(billingForms[kind.value].shape))
const titles:Record<string,string>={
  name:'Название',description:'Описание',currency_code:'Валюта',default_customer_billing:'Тариф клиента по умолчанию',
  default_price:'Цена за минуту',default_price_peak:'Цена в пик',default_t1:'T1',default_t2:'T2',
  default_use_for_number_format:'Формат номера',peak_offpeak:'Пиковая цена',default_peak_starts_hour:'Начало пика, ч',
  default_peak_starts_minute:'Начало пика, мин',default_peak_ends_hour:'Конец пика, ч',default_peak_ends_minute:'Конец пика, мин',
  default_weekend_start:'Первый выходной',id_billing:'Тариф',prefix_number:'Префикс',fixed_number:'Точный номер',
  price:'Цена за минуту',price_peak:'Цена в пик',toll_free:'Бесплатно',t1:'T1',t2:'T2',use_for_number_format:'Формат номера',
  id_customer_assignment:'Клиент',id_operator_assignment:'Оператор',ip:'IP',mask:'Маска',number:'Номер',fixed:'Точный номер',
  side:'Сторона',domain:'Домен',code:'Код валюты',custom_code:'Обозначение',main_currency:'Основная валюта',
}
const flags=['default_customer_billing','peak_offpeak','toll_free','fixed','main_currency']
const integers=['default_t1','default_t2','t1','t2','mask','default_peak_starts_hour','default_peak_ends_hour',
  'default_peak_starts_minute','default_peak_ends_minute']
const parents:Record<string,BillingKind>={id_billing:'billing',id_operator_assignment:'billing_operator_assignment',
  id_customer_assignment:'billing_customer_assignment',currency_code:'currency'}
function options(k:string):{value:string|number|null,label:string}[]|undefined {
  const unset={value:null,label:'—'}
  if(k==='default_weekend_start') return [unset,...['Вс','Пн','Вт','Ср','Чт','Пт','Сб'].map((day,i)=>({value:i+1,label:t(day)}))]
  if(k==='side') return [{value:'src',label:t('Источник')},{value:'dst',label:t('Назначение')},{value:'both',label:t('Обе стороны')}]
  if(k.endsWith('number_format')) return [...k==='use_for_number_format'?[unset]:[],{value:'original',label:t('Исходный')},
    {value:'normalized',label:t('Без + и 00')},{value:'both',label:t('Оба формата')}]
  if(parents[k]) return [...k==='currency_code'?[unset]:[],...(state.value?.entries||[])
    .filter(r=>r.kind===parents[k] && r.values).map(r=>({value:k==='currency_code'?String(r.values!.code):r.id,label:r.title}))]
}
function describe(values:BillingData) {
  return Object.entries(values).filter(([k,v])=>v!==null && k!=='name' && k!=='description' && !(flags.includes(k)&&!v))
    .map(([k,v])=>flags.includes(k)?t(titles[k]||k):t(titles[k]||k)+' '+(options(k)?.find(o=>o.value===v)?.label??v)).join(' · ')
}
function edit(row?:BillingEntry) {
  editing.value=row?.id
  const defaults:BillingData={name:'',default_t1:1,default_t2:1,default_use_for_number_format:'both',
    t1:1,t2:1,mask:32,side:'both',default_peak_starts_minute:0,default_peak_ends_minute:0}
  draft.value=row?.values?{...row.values}:Object.fromEntries(fields.value.map(k=>[k,flags.includes(k)?0:defaults[k]??null]))
  message.value=''
  visible.value=true
}
const controller=new AbortController()
const signal=controller.signal
onBeforeUnmount(()=>controller.abort())
async function run(command?:BillingCommand,nextPage=page.value,nextHours=hours.value,nextPrices=prices.value) {
  if(busy.value) return
  busy.value=true
  message.value=''
  try {
    if(command) {
      await $fetch('/api/native-billing',{method:'POST',body:command,retry:0,signal})
      visible.value=false
      message.value=command.action==='reload'?'Сенсоры подтвердили загрузку тарифов':'Готово'
    }
    state.value=await $fetch<NativeBillingPage>('/api/native-billing',{query:{page:nextPage,hours:nextHours,calls:nextPrices?'1':undefined},retry:0,signal})
    page.value=nextPage
    hours.value=nextHours
    prices.value=nextPrices
    selected.value=[]
    connection.value='БД на связи'
  } catch(e) {
    if(signal.aborted) return
    const code=(e as {statusCode?:number}).statusCode
    message.value=code===409?'Обновите список и проверьте зависимости':code===403?'Нет доступа':
      command?.action==='reload'?'Не все сенсоры подтвердили загрузку':'Не удалось выполнить операцию.'
  } finally {busy.value=false}
}
function save() {
  const data={...draft.value}
  for(const key of fields.value) if(data[key]==='') data[key]=null
  const parsed=billingForms[kind.value].safeParse(data)
  if(!parsed.success) {
    const key=String(parsed.error.issues[0]?.path[0]??'')
    message.value=t('Проверьте параметры тарифа')+(key?' · '+t(titles[key]||key):'')
    return
  }
  void run({action:'save',kind:kind.value,id:editing.value,version:state.value!.version,values:parsed.data})
}
function remove(row:BillingEntry) {
  if(confirm(t('Удалить запись?')+' '+row.title))
    void run({action:'delete',kind:row.kind,id:row.id,version:state.value!.version})
}
function reload() {
  if(confirm(t('Загрузить тарифы на включённых сенсорах?'))) void run({action:'reload',version:state.value!.version})
}
function apply() {
  const keys=state.value!.rows.filter(r=>r.canApply && selected.value.includes(r.stamp)).map(({ID,calldate,stamp})=>({ID,calldate,stamp}))
  if(keys.length && confirm(t('Обновить стоимость в исходных CDR?')+' '+keys.length))
    void run({action:'apply',version:state.value!.version,keys})
}
function amount(r:RateResult|null) {return r?r.name+' · '+r.seconds+' '+t('с')+' · '+r.amount+' '+r.currency:'—'}
onMounted(()=>run())
</script>

<template>
  <section class="compact-ui vm-list native-billing">
    <header class="vm-bar">
      <h1>{{ t('Биллинг') }}</h1>
      <button class="action" :class="{primary:!prices}" :disabled="busy" @click="run(undefined,1,hours,false)">{{ t('Тарифы') }}</button>
      <button v-if="identity?.nativeActions?.billingPrices" class="action" :class="{primary:prices}" :disabled="busy"
        @click="run(undefined,1,hours,true)">{{ t('Переоценка CDR') }}</button>
      <button class="action push" :disabled="busy" @click="run()"><RefreshCw :size="14"/>{{ t('Обновить') }}</button>
      <button v-if="!prices && state" class="action" :disabled="busy" @click="reload">{{ t('Загрузить на сенсоры') }}</button>
    </header>
    <div v-if="!prices" class="vm-bar">
      <select v-model="kind" class="control" :aria-label="t('Раздел')" @change="filter=''">
        <option v-for="k in billingKinds" :key="k" :value="k">{{ t(billingNames[k]) }}</option>
      </select>
      <input v-model="filter" class="control search" :placeholder="t('Поиск')">
      <span>{{ records.length }}</span>
      <button v-if="rights?.create" class="action primary" :disabled="busy" @click="edit()"><Plus :size="14"/>{{ t('Добавить') }}</button>
    </div>
    <div v-else class="vm-bar">
      <select class="control" :value="hours" :aria-label="t('Период')" :disabled="busy" @change="run(undefined,1,Number(($event.target as HTMLSelectElement).value))">
        <option v-for="n in [1,6,24,168,720]" :key="n" :value="n">{{ n }} {{ t('ч') }}</option>
      </select>
      <button class="action" :disabled="busy||page===1" :aria-label="t('Назад')" @click="run(undefined,page-1)"><ChevronLeft :size="14"/></button>
      {{ page }}
      <button class="action" :disabled="busy||!state?.more" :aria-label="t('Далее')" @click="run(undefined,page+1)"><ChevronRight :size="14"/></button>
      <button v-if="state?.canApply" class="action primary push" :disabled="busy||!selected.length" @click="apply()">{{ t('Переоценить') }} · {{ selected.length }}</button>
      <span v-else>{{ t('Только чтение') }}</span>
    </div>
    <div v-if="message && !visible" role="status" class="vm-bar">{{ t(message) }}</div>
    <div v-if="state && !state.supported" class="vm-bar">{{ t('Есть неподдерживаемые условия. Расчёт и переоценка отключены.') }}</div>
    <div class="vm-scroll">
      <table v-if="!prices && records.length">
        <thead><tr><th style="width:25%">{{ t('Название') }}</th><th>{{ t('Параметры') }}</th>
          <th style="width:19%">{{ t('Описание') }}</th><th style="width:184px">{{ t('Действия') }}</th></tr></thead>
        <tbody><tr v-for="r in records" :key="r.kind+r.id">
          <td class="vm-name">#{{ r.id }} · {{ r.title }}</td>
          <td :data-label="t('Параметры')" class="params">{{ r.values?describe(r.values):t('Только чтение') }}</td>
          <td :data-label="t('Описание')">{{ r.values?.description||'—' }}</td>
          <td class="buttons"><button v-if="r.values && rights?.edit" class="action" :disabled="busy" @click="edit(r)">{{ t('Изменить') }}</button>
            <button v-if="r.values && rights?.remove" class="action" :disabled="busy" @click="remove(r)">{{ t('Удалить') }}</button></td>
        </tr></tbody>
      </table>
      <table v-else-if="prices && state?.rows.length">
        <thead><tr><th style="width:27%">CDR · UTC</th><th>{{ t('Клиент') }}</th><th>{{ t('Сохранено') }}</th>
          <th>{{ t('Оператор') }}</th><th>{{ t('Сохранено') }}</th></tr></thead>
        <tbody><tr v-for="r in state.rows" :key="r.stamp">
          <td class="vm-name">
            <input v-if="r.canApply" v-model="selected" type="checkbox" :value="r.stamp" :aria-label="'CDR '+r.ID">
            <NuxtLink :to="'/calls'+callFragment(r)">#{{ r.ID }} · {{ r.calldate }}</NuxtLink>
            <div>{{ r.caller }} → {{ r.called }} · {{ r.connect_duration||0 }} {{ t('с') }}</div></td>
          <td :data-label="t('Клиент')" class="params">{{ amount(r.customer) }}</td><td :data-label="t('Сохранено')">{{ r.storedCustomer }}</td>
          <td :data-label="t('Оператор')" class="params">{{ amount(r.operator) }}</td><td :data-label="t('Сохранено')">{{ r.storedOperator }}</td>
        </tr></tbody>
      </table>
      <div v-else class="vm-empty">{{ t(busy?'Загрузка…':'Нет данных') }}</div>
    </div>
    <Dialog v-model:visible="visible" modal class="compact-ui vm-dialog" :header="t(billingNames[kind])+(editing?' #'+editing:'')"
      :draggable="false" :pt="{mask:{class:'vm-mask'}}" :style="{width:'580px',maxWidth:'96vw'}" :closable="!busy" :close-on-escape="!busy">
      <form class="editor" @submit.prevent="save">
        <template v-for="k in fields" :key="k">
          <label v-if="flags.includes(k)" class="flag"><input v-model="draft[k]" type="checkbox" :true-value="1" :false-value="0">{{ t(titles[k]||k) }}</label>
          <label v-else-if="!k.startsWith('default_peak_') && !['default_price_peak','default_weekend_start'].includes(k) || draft.peak_offpeak" :class="{wide:k==='description'}">
            {{ t(titles[k]||k) }}
            <select v-if="options(k)" v-model="draft[k]" class="control">
              <option v-for="o in options(k)" :key="String(o.value)" :value="o.value">{{ o.label }}</option>
            </select>
            <input v-else-if="integers.includes(k)" v-model.number="draft[k]" class="control" type="number" min="0">
            <input v-else v-model="draft[k]" class="control" :disabled="k==='code' && !!editing" :inputmode="k.includes('price')?'decimal':'text'">
          </label>
        </template>
        <span v-if="kind==='billing_rule'" class="wide">{{ t('Укажите префикс или точный номер.') }}</span>
        <span v-if="kind==='billing' && draft.peak_offpeak" class="wide">UTC</span>
        <div v-if="message" role="alert" class="wide">{{ t(message) }}</div>
        <div class="wide footer">
          <button type="button" class="action push" :disabled="busy" @click="visible=false">{{ t('Отмена') }}</button>
          <button class="action primary" :disabled="busy">{{ t('Сохранить') }}</button>
        </div>
      </form>
    </Dialog>
  </section>
</template>

<style scoped>
.push { margin-left:auto }
.control { min-width:0; max-width:100% }
.search { flex:1 1 130px; max-width:360px }
.params,.vm-name { white-space:normal; overflow-wrap:anywhere }
.vm-name a { color:#1551ac }
.buttons { grid-column:1/-1 }
.buttons button+button { margin-left:4px }
.editor { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(204px,100%),1fr)); gap:8px; padding:10px }
.editor label { display:grid; gap:3px; min-width:0 }
.editor label.flag,.footer { display:flex; align-items:center; gap:6px }
.editor .control { width:100% }
.wide { grid-column:1/-1 }
[role=alert] { color:#bb3447 }
</style>
