<script setup lang="ts">
import { Download } from '@lucide/vue'
import { directoryTable, type DirectoryCsvKind } from '#shared/nativeDirectoryCsv'

const props=defineProps<{kind:DirectoryCsvKind,rows:{id:number}[]}>()
const { t }=useUiLanguage()
const busy=ref(false)
const warning=ref('')
watch(()=>props.rows,()=>{warning.value=''})
async function download() {
  if (busy.value || !props.rows.length) return
  const kind=props.kind
  const ids=props.rows.map(row=>row.id)
  warning.value=''
  busy.value=true
  try {
    const file=await $fetch<Blob>('/api/native-directory-csv',{method:'POST',query:{kind},
      body:{ids},responseType:'blob',retry:0})
    const link=document.createElement('a')
    link.href=URL.createObjectURL(file)
    link.download=directoryTable(kind)+'.csv'
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),1000)
  } catch(e) {
    const code=(e as {statusCode?:number}).statusCode
    warning.value=code===413 ? 'Файл слишком большой. Уточните поиск в справочнике.'
      : code===409 ? 'Справочник изменён. Обновите список и повторите.' : 'Не удалось выгрузить справочник.'
  } finally {busy.value=false}
}
</script>

<template>
  <button class="action export" :disabled="busy || !rows.length" :title="t('Выгрузить все найденные записи в CSV')" @click="download">
    <Download :size="14" />{{ t('Экспорт CSV') }}
  </button>
  <span v-if="warning" class="warning" role="alert">{{ t(warning) }}</span>
</template>

<style scoped>
.warning { color:#b82f43; flex-basis:100% }
</style>
