<script setup lang="ts">
const { formatTime, formatSensorTime, zoneLabel } = useTimeZone()
import { ArrowLeft, ChevronLeft, ChevronRight, Plus, RefreshCw, Search } from '@lucide/vue'
import { callFragment,type CallKey } from '#shared/cdrLinks'
import type { AttachmentInput } from '#shared/nativeAttachment'
import { nativeTicketChange,type NativeTicketChange,type TrackerFields,type TrackerOption,type TrackerPage } from '#shared/nativeTickets'
const props=defineProps<{call?:CallKey}>()
const emit=defineEmits<{back:[],tickets:[key:string,present:boolean]}>()
const { t }=useUiLanguage()
const connection=useState<string>('connection')
const call=props.call && {ID:props.call.ID,calldate:props.call.calldate}
const linked=ref(!!call),selected=ref<number>()
const filter=reactive({status:call?'all':'open',category:'',assigned:'',q:'',page:1})
const data=ref<TrackerPage>()
const item=computed(()=>data.value?.item)
const busy=ref(false),error=ref(''),body=ref('')
const draft=ref<TrackerFields>(),visible=ref(false)
useCallEditor(()=>visible.value || !!body.value)
const upload=ref<{read:()=>Promise<AttachmentInput|undefined>,clear:()=>void}>()
const controller=new AbortController()
const signal=controller.signal
const changes:Record<string,string>={title:'Тема',description:'Описание',status:'Статус',priority:'Приоритет',category:'Категория',assigned:'Исполнитель',deadline:'Срок'}
const label=(options:TrackerOption[],id:number)=>options.find(o=>o.id===id)?.name ?? '#'+id
const pages=computed(()=>Math.max(1,Math.ceil((data.value?.total||0)/30)))
const canCreate=computed(()=>data.value?.categories.some(c=>c.write) && data.value.statuses.length && data.value.priorities.length)
const canLink=computed(()=>call && item.value?.canEdit && !item.value.calls.some(c=>c.ID===call.ID))
async function load(id?:number) {
  const page=await $fetch<TrackerPage>('/api/native-tickets',{query:{...filter,category:filter.category||undefined,
    assigned:filter.assigned||undefined,id,...(linked.value && call ? {cdr:call.ID,date:call.calldate} : {})},retry:0,signal})
  data.value=page
  selected.value=id
  if(!call) connection.value='БД на связи'
  if(call && linked.value && !filter.category && !filter.assigned && !filter.q && filter.status==='all')
    emit('tickets',callFragment(call),page.total>0)
}
async function run(id?:number,change?:NativeTicketChange) {
  if(busy.value) return
  busy.value=true
  error.value=''
  try {
    if(change) {
      if(change.action==='comment' && upload.value) {
        try { change.file=await upload.value.read() } catch { return }
      }
      const parsed=nativeTicketChange.safeParse(change)
      if(!parsed.success) {error.value='Проверьте поля и уберите символы < и >';return}
      const saved=await $fetch('/api/native-tickets',{method:'POST',body:parsed.data,signal,retry:0})
      id=saved.id
      visible.value=false
      if(call && (change.action==='create'||change.action==='link')) emit('tickets',callFragment(call),true)
    }
    await load(id)
    body.value=''
    upload.value?.clear()
  } catch(e) {
    if(signal.aborted) return
    const code=(e as {statusCode?:number}).statusCode
    error.value=code===409?'Обращение изменилось. Обновите список.':code===403?'Нет доступа':'Обращения недоступны.'
  } finally {busy.value=false}
}
function search() {
  filter.page=1
  void run()
}
function edit(create=false) {
  const d=data.value
  if(!d) return
  const preferred=(options:TrackerOption[])=>options.find(o=>o.preferred)?.id??options[0]?.id??0
  const row=item.value
  draft.value=!create && row ? {title:row.title,description:row.description,status:row.status,category:row.category,
    priority:row.priority,assigned:row.assigned,deadline:row.deadline} : {
    title:'',description:'',status:preferred(d.statuses),category:preferred(d.categories.filter(c=>c.write)),
    priority:preferred(d.priorities),assigned:d.agents.some(a=>a.id===d.me)?d.me:null,deadline:null,
  }
  error.value=''
  visible.value=true
}
function save() {
  if(!draft.value) return
  const fields={...draft.value}
  const row=item.value
  void run(undefined,row ? {action:'edit',id:row.id,version:row.version,fields} : {action:'create',fields,call})
}
function dateChanged(e:Event) {
  const v=(e.target as HTMLInputElement).value
  if(draft.value) draft.value.deadline=v ? v.replace('T',' ')+(v.length===16?':00':'') : null
}
onMounted(()=>run())
onBeforeUnmount(()=>controller.abort())
function backToList() {
  if(body.value && !window.confirm(t('Вернуться к списку и потерять несохранённые изменения обращения?'))) return
  if(item.value) void run()
  else emit('back')
}
</script>

<template>
  <section class="compact-ui vm-list tracker" :class="{embedded:call}">
    <header class="vm-bar">
      <button v-if="item||call" class="action" :disabled="busy" @click="backToList">
        <ArrowLeft :size="14"/>{{ t(item?'Обращения':'Обзор') }}</button>
      <h1 v-if="!item">{{ t('Обращения') }} · {{ data?.total??'—' }}</h1>
      <h1 v-else>#{{ item.id }} · {{ item.title }}</h1>
      <button v-if="call && !item" class="action" :aria-pressed="linked" :disabled="busy" @click="linked=!linked;search()">
        {{ t(linked?'Привязать к существующему':'Связанные с CDR') }}</button>
      <button class="action push" :disabled="busy" @click="run(selected)"><RefreshCw :size="14"/>{{ t('Обновить') }}</button>
      <button v-if="!item && canCreate" class="action primary" :disabled="busy" @click="edit(true)">
        <Plus :size="14"/>{{ t('Новое обращение') }}</button>
      <button v-if="item?.canEdit" class="action primary" :disabled="busy" @click="edit()">{{ t('Изменить') }}</button>
      <button v-if="canLink && item && call" class="action" :disabled="busy"
        @click="run(item.id,{action:'link',id:item.id,version:item.version,call})">{{ t('Привязать CDR') }}</button>
    </header>
    <div v-if="error && !visible" role="alert" class="vm-bar">{{ t(error) }}</div>
    <template v-if="data && !item">
      <form class="vm-bar filters" @submit.prevent="search">
        <input v-model="filter.q" class="control" :placeholder="t('Поиск обращений')" maxlength="100">
        <select v-model="filter.status" class="control" :aria-label="t('Статус')" @change="search">
          <option value="open">{{ t('Открытые') }}</option><option value="all">{{ t('Все статусы') }}</option>
          <option v-for="o in data.statuses" :key="o.id" :value="String(o.id)">{{ o.name }}</option>
        </select>
        <select v-model="filter.category" class="control" :aria-label="t('Категория')" @change="search">
          <option value="">{{ t('Все категории') }}</option><option v-for="o in data.categories" :key="o.id" :value="String(o.id)">{{ o.name }}</option>
        </select>
        <select v-model="filter.assigned" class="control" :aria-label="t('Исполнитель')" @change="search">
          <option value="">{{ t('Все исполнители') }}</option><option v-for="o in data.agents" :key="o.id" :value="String(o.id)">{{ o.name }}</option>
        </select>
        <button class="action" :disabled="busy"><Search :size="14"/>{{ t('Найти') }}</button>
      </form>
      <div class="vm-scroll">
        <div v-if="!data.rows.length" class="vm-empty">{{ t('Обращений не найдено') }}</div>
        <table v-else>
          <thead><tr><th style="width:29%">{{ t('Тема') }}</th><th>{{ t('Статус') }}</th><th>{{ t('Категория') }}</th>
            <th style="width:95px">{{ t('Приоритет') }}</th><th>{{ t('Исполнитель') }}</th><th style="width:150px">{{ t('Срок') }} {{ zoneLabel }}</th>
            <th style="width:150px">{{ t('Изменено') }} {{ zoneLabel }}</th></tr></thead>
          <tbody><tr v-for="r in data.rows" :key="r.id">
            <td class="vm-name"><button class="link" :disabled="busy" @click="run(r.id)">#{{ r.id }} · {{ r.title }}</button></td>
            <td class="vm-status">{{ label(data.statuses,r.status) }}</td>
            <td :data-label="t('Категория')">{{ label(data.categories,r.category) }}</td>
            <td :data-label="t('Приоритет')">{{ r.priority }}</td><td :data-label="t('Исполнитель')">{{ r.assignee||'—' }}</td>
            <td :data-label="t('Срок')+' '+zoneLabel">{{ r.deadline?formatTime(r.deadline,true):'—' }}</td><td :data-label="t('Изменено')+' '+zoneLabel">{{ formatTime(r.updated,true) }}</td>
          </tr></tbody>
        </table>
      </div>
      <footer class="vm-bar"><button class="action" :disabled="busy||filter.page<=1" :aria-label="t('Назад')" @click="filter.page--;run()"><ChevronLeft :size="14"/></button>
        {{ filter.page }} / {{ pages }}
        <button class="action" :disabled="busy||filter.page>=pages" :aria-label="t('Далее')" @click="filter.page++;run()"><ChevronRight :size="14"/></button></footer>
    </template>
    <div v-else-if="data && item" class="vm-scroll detail">
      <div class="vm-bar"><b>{{ label(data.statuses,item.status) }}</b>{{ label(data.categories,item.category) }} · {{ t('Приоритет') }} {{ item.priority }}
        <span>{{ t('Исполнитель') }} · {{ item.assignee||'—' }}</span><span>{{ t('Срок') }} · {{ item.deadline?item.deadline+' '+zoneLabel:'—' }}</span></div>
      <article><b>{{ item.creator }}</b><p>{{ item.description }}</p>
        <NuxtLink v-for="c in item.calls" :key="c.ID" class="link" :to="'/calls'+callFragment(c)">CDR #{{ c.ID }} · {{ formatSensorTime(c.calldate,true) }} {{ zoneLabel }}</NuxtLink>
      </article>
      <form v-if="item.canComment" :key="item.id" class="vm-bar" @submit.prevent="run(item.id,{action:'comment',id:item.id,version:item.version,body})">
        <textarea v-model="body" class="control" maxlength="8000" required :placeholder="t('Комментарий')"/>
        <NativeAttachment v-if="item.canAttach" ref="upload" :disabled="busy"/>
        <button class="action" :disabled="busy||!body.trim()">{{ t('Добавить комментарий') }}</button>
      </form>
      <article v-for="c in item.comments" :key="c.id"><b>{{ c.author }}</b> · {{ formatTime(c.at,true) }} {{ zoneLabel }} · {{ c.title }}<p>{{ c.body }}</p>
        <a v-if="c.file && item.canDownload" download :href="`/api/native-ticket-attachment?ticket=${item.id}&comment=${c.id}`">{{ t('Скачать вложение') }} · <bdi>{{ c.file }}</bdi></a>
        <small v-else>{{ c.file }}</small>
      </article>
      <h2 v-if="item.changes.length">{{ t('История изменений') }}</h2>
      <article v-for="h in item.changes" :key="h.id">{{ formatTime(h.at,true) }} {{ zoneLabel }} · {{ h.author }} · <b>{{ t(changes[h.field]||h.field) }}</b>
        <p>{{ h.before||'—' }} → {{ h.after||'—' }}</p></article>
    </div>
    <Dialog :close-on-escape="false" v-model:visible="visible" modal class="compact-ui vm-dialog" :header="t(item?'Изменить обращение':'Новое обращение')"
      :style="{width:'560px',maxWidth:'96vw'}" :pt="{mask:{class:'vm-mask'}}" :draggable="false" :closable="!busy">
      <form v-if="draft && data" class="editor" @submit.prevent="save">
        <label class="wide">{{ t('Тема') }}<input v-model="draft.title" class="control" required maxlength="255"></label>
        <label class="wide">{{ t('Описание') }}<textarea v-model="draft.description" class="control" maxlength="8000"/></label>
        <label>{{ t('Статус') }}<select v-model="draft.status" class="control" required>
          <option v-for="o in data.statuses" :key="o.id" :value="o.id">{{ o.name }}</option></select></label>
        <label>{{ t('Категория') }}<select v-model="draft.category" class="control" required>
          <option v-for="o in data.categories.filter(c=>c.write)" :key="o.id" :value="o.id">{{ o.name }}</option></select></label>
        <label>{{ t('Приоритет') }}<select v-model="draft.priority" class="control" required>
          <option v-for="o in data.priorities" :key="o.id" :value="o.id">{{ o.name }}</option></select></label>
        <label>{{ t('Исполнитель') }}<select v-model="draft.assigned" class="control">
          <option :value="null">—</option><option v-for="o in data.agents" :key="o.id" :value="o.id">{{ o.name }}</option></select></label>
        <label class="wide">{{ t('Срок') }} UTC<input type="datetime-local" class="control" step="1" :value="draft.deadline?.replace(' ','T')" @change="dateChanged"></label>
        <div v-if="error" class="wide" role="alert">{{ t(error) }}</div>
        <div class="wide footer"><span v-if="call && !item">CDR #{{ call.ID }}</span>
          <button type="button" class="action push" :disabled="busy" @click="visible=false">{{ t('Отмена') }}</button>
          <button class="action primary" :disabled="busy">{{ t('Сохранить') }}</button></div>
      </form>
    </Dialog>
  </section>
</template>
<style scoped>
.push { margin-left:auto }
.tracker.embedded { height:100%; min-height:280px }
.filters .control { width:auto; min-width:0; max-width:100%; flex:1 1 124px }
.filters input.control { flex:2 1 175px }
.link { display:block; text-align:left; color:#1551ac; max-width:100%; overflow:hidden; text-overflow:ellipsis }
h1,.detail,.link { overflow-wrap:anywhere }
.detail article,h2 { padding:8px 10px; border-bottom:1px solid var(--ui-line); font-size:12px }
.detail p { white-space:pre-wrap; margin:4px 0 }
.detail a[download] { color:#1551ac; text-decoration:underline }
textarea.control { min-height:60px; flex:1 1 225px; resize:vertical }
.editor { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(195px,100%),1fr)); gap:8px; padding:10px }
.editor label { display:grid; min-width:0; gap:3px }
.editor .control { width:100%; min-width:0 }
.wide { grid-column:1/-1 }
.footer { display:flex; gap:6px; align-items:center }
[role=alert] { color:#bb3447 }
</style>
