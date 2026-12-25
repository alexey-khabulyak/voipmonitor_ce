<script setup lang="ts">
import { Upload } from '@lucide/vue'
import { codebookRows, csvFileLimit } from '#shared/nativeDirectoryImport'
import { codebookFits, type CodebookPage } from '#shared/nativeCodebooks'
import { directoryCsvColumns } from '#shared/nativeDirectoryCsv'

const props=defineProps<{book:CodebookPage,title:string}>()
const emit=defineEmits<{saved:[book:CodebookPage]}>()
const { t }=useUiLanguage()
const visible=ref(false)
const busy=ref(false)
const notice=ref('')
const fileName=ref('')
const fileInput=ref<HTMLInputElement>()
const csv=ref('')
const preview=ref<{id?:number,original?:string,name:string,members:string}[]>([])
const added=computed(()=>preview.value.filter(row=>!row.id).length)

function reset() {
  fileName.value=''
  csv.value=''
  preview.value=[]
  notice.value=''
}
async function load(event:Event) {
  const input=event.target as HTMLInputElement
  const file=input.files?.[0]
  input.value=''
  reset()
  if (!file) return
  fileName.value=file.name
  busy.value=true
  try {
    if (file.size>csvFileLimit) throw new Error()
    const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())
    const {rows,kind,rights,latin1}=props.book
    const changes=codebookRows(kind,text)
    if (changes.some(({id})=>!rights[id?'edit':'create']) ||
        rows.length+changes.filter(row=>!row.id).length>500) {
      notice.value='Проверьте права на создание и правку групп и лимит в 500 записей.'
      return
    }
    const plan=[]
    for (const {id,data} of changes) {
      if (!codebookFits(data,latin1)) {
        notice.value='Кодировка справочника не поддерживает эти символы.'
        return
      }
      const original=rows.find(row=>row.id===id)
      if ((id && !original?.supported) || rows.some(row=>row.id!==id && row.name.toLowerCase()===data.name.toLowerCase())) {
        notice.value='Проверьте ID, доступность групп для правки и уникальность названий.'
        return
      }
      plan.push({id,original:original?.name,name:data.name,members:data.members})
    }
    csv.value=text
    preview.value=plan
  } catch {
    notice.value='Проверьте формат CSV и размер файла до 512 КиБ.'
  } finally {busy.value=false}
}
async function save() {
  if (!preview.value.length || busy.value) return
  busy.value=true
  const {kind,revision}=props.book
  try {
    const saved=await $fetch<CodebookPage>('/api/native-codebooks',{method:'PUT',query:{kind},
      body:{revision,csv:csv.value},retry:0})
    emit('saved',saved)
    visible.value=false
  } catch (e) {
    reset()
    notice.value=(e as {statusCode?:number}).statusCode===409
      ? 'Конфликт записей. Закройте окно, обновите список и проверьте CSV.' : 'Не удалось сохранить изменения.'
  } finally {busy.value=false}
}
</script>

<template>
  <button class="action import" @click="reset(); visible=true"><Upload :size="14" />{{ t('Импорт CSV') }}</button>
  <Dialog v-model:visible="visible" modal class="compact-ui vm-dialog" :header="t('Импорт CSV')+' · '+title"
    :draggable="false" :style="{width:'530px'}" :pt="{mask:{class:'vm-mask'}}" :closable="!busy" :close-on-escape="!busy"
    :close-button-props="{'aria-label':t('Закрыть'),severity:'secondary',text:true}">
    <form class="book-import" @submit.prevent="save">
      <span>{{ t('Запись с указанным ID будет заменена. Для новой группы оставьте ID пустым.') }}</span>
      <code>sep=;<br />{{ directoryCsvColumns[book.kind].join(';') }}</code>
      <div class="select-file">
        <input ref="fileInput" hidden type="file" accept=".csv,text/csv" :disabled="busy" @change="load" />
        <button type="button" class="action" :disabled="busy" @click="fileInput?.click()">{{ t('Выбрать файл') }}</button>
        <span>{{ fileName || t('Файл CSV')+' · UTF-8 · 512 KiB' }}</span>
      </div>
      <template v-if="preview.length">
        <strong>{{ t('Новых групп') }} {{ added }} · {{ t('Групп на замену') }} {{ preview.length-added }}</strong>
        <div class="plan">
          <div v-for="(row,i) in preview" :key="i">
            <span>{{ row.id ? '#'+row.id : '+' }}</span>
            <span><template v-if="row.id && row.original!==row.name">{{ row.original }} → </template>{{ row.name }}</span>
            <span>{{ row.members }}</span>
          </div>
        </div>
      </template>
      <span v-if="notice" role="alert">{{ t(notice) }}</span>
      <div class="buttons">
        <button type="button" class="action" :disabled="busy" @click="visible=false">{{ t('Отмена') }}</button>
        <button class="action primary" :disabled="busy || !preview.length">{{ t('Сохранить') }}</button>
      </div>
    </form>
  </Dialog>
</template>

<style scoped>
.book-import { background:white; display:grid; grid-template-columns:minmax(0,1fr); gap:8px; padding:10px 12px; font-size:12px; overflow-wrap:anywhere }
.book-import code { color:var(--ui-muted); font-size:11px }
.select-file { display:flex; gap:7px; align-items:center }
.select-file button { flex-shrink:0 }
.select-file span { min-width:0 }
.plan { overflow:auto; max-height:32vh }
.plan div { display:grid; grid-template-columns:74px 1fr 1fr; gap:5px; padding:4px; border-bottom:1px solid var(--ui-line); white-space:pre-line }
.buttons { display:flex; justify-content:flex-end; gap:6px }
.book-import [role=alert] { color:#b82f43 }
</style>
