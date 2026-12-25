<script setup lang="ts">
import { Check, ChevronLeft, ChevronRight, Pencil, Plus, RefreshCw, Trash2 } from '@lucide/vue'
import { codebookData, codebookFits, type CodebookEntry, type CodebookKind, type CodebookPage } from '#shared/nativeCodebooks'

const { t } = useUiLanguage()
const { identity } = useAccess()
const kinds = identity.value?.nativeActions?.codebooks ?? []
const kind = ref<CodebookKind>(kinds[0] ?? 'ip')
const titles = {ip:'IP-адреса',number:'Телефонные номера',domain:'SIP-домены',ua:'User-Agent'}
const hints = {
  ip:'По одному IPv4 или адресу сети CIDR в строке.',
  number:'Номера 500 и 77% задают префиксы.',
  domain:'Укажите домен или маску поддоменов, например %.example.',
  ua:'Укажите User-Agent или маску с %, например Phone%.',
}
const flags = {server:'Сервер',trunk:'Транк',sipHistory:'Группа для истории SIP'}
const connection = useState<string>('connection')
const {data,status,error,refresh}=useFetch<CodebookPage>('/api/native-codebooks',{
  query:{kind},server:false,retry:0,
})
const book=computed(()=>status.value==='success' && data.value?.kind===kind.value ? data.value : undefined)
watchEffect(()=>{connection.value = error.value ? 'Ошибка связи' : book.value ? 'На связи' : 'Подключение'})
const page=ref(1)
const search=ref('')
const visible=ref(false)
const busy=ref(false)
const removing=ref(false)
function confirmRemoval(row:CodebookEntry) {
  if (!book.value?.rights.delete || !row.supported) return
  Object.assign(draft,{id:row.id,revision:book.value.revision,name:row.name,members:row.members})
  notice.value=''
  removing.value=true
}
async function remove() {
  if (!book.value?.rights.delete || busy.value || notice.value) return
  busy.value=true
  try {
    const {id,revision}=draft
    data.value=await $fetch<CodebookPage>('/api/native-codebooks',{method:'PUT',query:{kind:kind.value},
      body:{action:'delete',id,revision},retry:0})
    removing.value=false
  } catch(e) {
    const code=(e as {statusCode?:number}).statusCode
    notice.value=code===422 ? 'Группа используется в настройках VoIPmonitor. Удаление заблокировано.'
      : code===409 ? 'Список изменился. Закройте окно и обновите страницу.'
      : 'Не удалось проверить ссылки или удалить группу. Обновите список.'
  } finally {busy.value=false}
}
const notice=ref('')
const draft=reactive({id:0,revision:'',name:'',members:'',note:'',side:0,server:false,trunk:false,sipHistory:false})
const matches=computed(()=>{
  const term=search.value.trim().toLowerCase()
  return (book.value?.rows??[]).filter(row=>!term ||
    [row.name,row.members,row.note].some(value=>value.toLowerCase().includes(term)))
})
const pages=computed(()=>Math.max(1,Math.ceil(matches.value.length/30)))
const rows=computed(()=>matches.value.slice(30*(page.value-1),30*page.value))
watch(kind,()=>{search.value='';page.value=1})
watch(search,()=>{page.value=1})
watch(pages,count=>{page.value=Math.min(count,page.value)})
function open(row?:CodebookEntry) {
  if (!book.value || !book.value.rights[row?'edit':'create'] || (row && !row.supported)) return
  Object.assign(draft,{revision:book.value.revision,id:row?.id??0,name:row?.name??'',note:row?.note??'',
    members:row?.members??'',side:row?.side??0,server:!!row?.server,trunk:!!row?.trunk,sipHistory:!!row?.sipHistory})
  notice.value=''
  visible.value=true
}
async function submit() {
  if (busy.value || !book.value) return
  const {id,revision,name,note,members,side,server,trunk,sipHistory}=draft
  const selected=kind.value
  const change=codebookData.safeParse({kind:selected,name,note,members,
    ...(selected==='ip'?{server,trunk,sipHistory}:selected==='domain'?{side}:{})})
  if (!change.success) {
    notice.value='Проверьте название, значения и примечание. В группе допустимо до 12 условий.'
    return
  }
  if (!codebookFits(change.data,book.value.latin1)) {
    notice.value='Кодировка справочника не поддерживает эти символы.'
    return
  }
  if (book.value.rows.some(row=>row.id!==id && row.name.toLowerCase()===change.data.name.toLowerCase())) {
    notice.value='Группа с таким названием уже есть.'
    return
  }
  busy.value=true
  try {
    const saved=await $fetch<CodebookPage>('/api/native-codebooks',{method:'PUT',query:{kind:selected},
      body:{revision,id:id||undefined,data:change.data},retry:0})
    data.value=saved
    visible.value=false
    search.value=''
    const index=saved.rows.findIndex(row=>id?row.id===id:row.name===change.data.name)
    await nextTick()
    page.value=Math.max(1,1+Math.floor(index/30))
  } catch(e) {
    notice.value=(e as {statusCode?:number}).statusCode===409
      ? 'Список изменился. Закройте окно и обновите страницу.' : 'Не удалось сохранить группу.'
  } finally {busy.value=false}
}
</script>

<template>
  <main class="compact-ui vm-list native-books">
    <header class="vm-bar">
      <h1>{{ t('Справочники') }}</h1>
      <button v-for="k in kinds" :key="k" class="action tab" :class="{primary:k===kind}" :aria-pressed="kind===k" @click="kind=k">{{ t(titles[k]) }}</button>
      <button class="action refresh" :aria-label="t('Обновить')" :title="t('Обновить')" :disabled="status==='pending'" @click="refresh()"><RefreshCw :size="14" /></button>
    </header>
    <div class="vm-bar">
      <input v-model="search" class="control search" type="search" :placeholder="t('Название или значение')" :aria-label="t('Поиск')" />
      <span>{{ matches.length }} / {{ book?.rows.length ?? '—' }}</span>
      <span v-if="book && !book.rights.edit && !book.rights.create && !book.rights.delete">{{ t('Только чтение') }}</span>
      <button v-if="book?.rights.create" class="action primary create" :disabled="book.rows.length>=500" @click="open()"><Plus :size="14" />{{ t('Новая группа') }}</button>
      <NativeCodebookImport v-if="book && (book.rights.create || book.rights.edit)" :key="kind+book.revision"
        :book="book" :title="t(titles[kind])" @saved="data=$event; search=''; page=1" />
      <NativeDirectoryExport v-if="book" :kind="kind" :rows="matches" />
    </div>
    <div :key="kind+page" class="vm-scroll">
      <p v-if="error" class="vm-empty" role="alert">{{ t('Не удалось загрузить справочники.') }}</p>
      <p v-else-if="!book" class="vm-empty" role="status">{{ t('Загрузка…') }}</p>
      <p v-else-if="!rows.length" class="vm-empty" role="status">{{ t('Ничего не найдено') }}</p>
      <table v-else :aria-label="t(titles[kind])">
        <thead><tr>
          <th>{{ t('Описание') }}</th><th>{{ t(titles[kind]) }}</th>
          <template v-if="kind==='ip'"><th v-for="(label,key) in flags" :key="key" class="flag">{{ t(label) }}</th></template>
          <th v-if="kind==='domain'" class="side">{{ t('Сторона') }}</th>
          <th>{{ t('Примечание') }}</th><th v-if="book.rights.edit || book.rights.delete" class="tools">{{ t('Действия') }}</th>
        </tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id">
            <td><strong>{{ row.name || '—' }}</strong></td>
            <td :data-label="t(titles[kind])">{{ row.members || '—' }}</td>
            <template v-if="kind==='ip'">
              <td v-for="(label,key) in flags" :key="key" class="flag" :data-label="t(label)">
                <Check v-if="row[key]" :size="14" :aria-label="t('Да')" /><span v-else>—</span>
              </td>
            </template>
            <td v-if="kind==='domain'" :data-label="t('Сторона')">{{ row.side===1?'A':row.side===2?'B':t('Любая сторона') }}</td>
            <td :data-label="t('Примечание')">{{ row.note || '—' }}</td>
            <td v-if="book.rights.edit || book.rights.delete" class="tools">
              <template v-if="row.supported">
                <button v-if="book.rights.edit" class="action" :aria-label="t('Изменить ·')+' '+row.name" :title="t('Изменить группу')" @click="open(row)"><Pencil :size="13" /></button>
                <button v-if="book.rights.delete" class="action remove" :aria-label="t('Удалить ·')+' '+row.name"
                  :title="t('Удалить группу')" @click="confirmRemoval(row)"><Trash2 :size="13" /></button>
              </template>
              <span v-else>{{ t('Только чтение') }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <footer v-if="pages>1" class="vm-bar">
      <button class="action" :disabled="page===1" :aria-label="t('Назад')" @click="page--"><ChevronLeft :size="14" /></button>
      {{ t('Страница') }} {{ page }} / {{ pages }}
      <button class="action" :disabled="page===pages" :aria-label="t('Далее')" @click="page++"><ChevronRight :size="14" /></button>
    </footer>
    <Dialog v-model:visible="removing" modal class="compact-ui vm-dialog" :header="t('Удалить группу')+' · '+t(titles[kind])"
      :draggable="false" :style="{width:'410px'}" :pt="{mask:{class:'vm-mask'}}" :closable="!busy" :close-on-escape="!busy"
      :close-button-props="{'aria-label':t('Закрыть'),severity:'secondary',text:true}">
      <form class="book-editor book-remove" @submit.prevent="remove">
        <strong>{{ t('Удалить «{name}»?',{name:draft.name}) }} · #{{ draft.id }}</strong>
        <div class="members">{{ draft.members }}</div>
        <p v-if="notice" role="alert">{{ t(notice) }}</p>
        <div class="buttons">
          <button type="button" class="action" autofocus :disabled="busy" @click="removing=false">{{ t(notice?'Закрыть':'Отмена') }}</button>
          <button v-if="!notice" type="submit" class="action" :disabled="busy">{{ t('Удалить') }}</button>
        </div>
      </form>
    </Dialog>
    <Dialog v-model:visible="visible" modal class="compact-ui vm-dialog" :header="t(draft.id?'Изменить группу':'Новая группа')"
      :draggable="false" :style="{width:'475px'}" :pt="{mask:{class:'vm-mask'}}" :closable="!busy" :close-on-escape="!busy"
      :close-button-props="{'aria-label':t('Закрыть'),severity:'secondary',text:true}">
      <form class="book-editor" @submit.prevent="submit">
        <label>{{ t('Описание') }}<input v-model="draft.name" name="name" class="control" required autofocus maxlength="255" /></label>
        <label>{{ t(titles[kind]) }}<textarea v-model="draft.members" name="members" class="control" required maxlength="1024" rows="5" /></label>
        <small>{{ t(hints[kind]) }}</small>
        <div v-if="kind==='ip'" class="checks">
          <label v-for="(label,key) in flags" :key="key"><input v-model="draft[key]" type="checkbox" :name="key" />{{ t(label) }}</label>
        </div>
        <label v-if="kind==='domain'">{{ t('Сторона') }}
          <select v-model="draft.side" class="control" name="side">
            <option :value="0">{{ t('Любая сторона') }}</option><option :value="1">A</option><option :value="2">B</option>
          </select>
        </label>
        <label>{{ t('Примечание') }}<textarea v-model="draft.note" name="note" class="control" maxlength="2048" rows="2" /></label>
        <p v-if="notice" role="alert">{{ t(notice) }}</p>
        <div class="buttons">
          <button type="button" class="action" :disabled="busy" @click="visible=false">{{ t('Отмена') }}</button>
          <button class="action primary" :disabled="busy">{{ t('Сохранить') }}</button>
        </div>
      </form>
    </Dialog>
  </main>
</template>

<style scoped>
.refresh,.create { margin-left:auto }
.native-books .search { width:235px; max-width:100% }
.native-books td { white-space:pre-line; overflow-wrap:anywhere }
.native-books .flag { width:85px; text-align:center; white-space:normal }
.flag svg { margin:auto; color:#08715a }
.book-remove { background:white }
.book-remove .members { white-space:pre-line; max-height:30vh; overflow:auto }
.book-remove [type=submit],.tools .remove { color:#b82f43 }
.tools button+button { margin-left:4px }
.tools { width:100px; text-align:right }
.side { width:120px }
footer,.buttons { justify-content:flex-end }
.book-editor { display:grid; gap:9px; font-size:12px; padding:10px 12px; overflow-wrap:anywhere }
.book-editor label { display:grid; min-width:0; gap:3px }
.book-editor textarea.control { height:auto; resize:vertical; line-height:17px }
.book-editor small { color:var(--ui-muted); font-size:11px; margin-top:-5px }
.checks,.checks label,.buttons { display:flex; flex-wrap:wrap; align-items:center; gap:6px }
.checks { gap:6px 12px }
.book-editor [role=alert] { color:#b82f43 }
@container (max-width:890px) {
  .native-books .flag { width:auto; text-align:left }
  .flag svg { margin:0 }
  .tools { grid-row:1; grid-column:2 }
}
@container (max-width:500px) {
  .native-books .search { flex:1 1 144px; min-width:0 }
  .native-books h1 { width:100% }
}
</style>
