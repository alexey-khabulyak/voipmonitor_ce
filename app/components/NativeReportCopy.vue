<script setup lang="ts">
import { reportCopy, type ReportCopyPreview } from '#shared/nativeReports'

const props = defineProps<{report:{id:number,name:string|null}}>()
const emit = defineEmits<{ close:[], saved:[] }>()
const { t } = useUiLanguage()
const name = ref(props.report.name ?? '')
const warning = ref('')
const saving = ref(false)
const query = {id:props.report.id}
const { data, status } = useFetch<ReportCopyPreview>('/api/native-report-copy', {
  query, server:false, retry:0, cache:'no-store', getCachedData:()=>undefined,
})
async function save() {
  if (saving.value || !data.value || status.value !== 'success') return
  const body = reportCopy.safeParse({name:name.value, revision:data.value.revision})
  if (!body.success) {
    warning.value = 'Введите от 1 до 255 символов. Используйте буквы, цифры, пробелы и простые знаки препинания.'
    return
  }
  saving.value = true
  try {
    await $fetch('/api/native-report-copy', {method:'POST', query, body:body.data, retry:0})
    emit('saved')
  } catch {
    warning.value = 'Не удалось создать копию. Закройте окно и обновите список.'
  } finally { saving.value = false }
}
</script>

<template>
  <NativeReportDialog title="Копировать отчёт" confirm="Копировать" :report="report" :saving="saving"
    :dirty="status === 'success' && !!name.trim()" :warning="warning" @save="save" @close="emit('close')">
    <div v-if="status === 'success' && data">
      <label>{{ t('Описание') }}<input v-model="name" autofocus maxlength="255" :disabled="saving" @input="warning = ''" /></label>
      <p>{{ t(data.private ? 'Частный' : 'Общий') }} · {{ t('Отключён') }}</p>
      <p>{{ t('История отправок и время последнего запуска останутся у исходного отчёта.') }}</p>
      <p v-if="data.private">{{ t(data.keepAccess ? 'Назначенные права сохранятся.' : 'Назначенные права не копируются.') }}</p>
    </div>
    <div v-else role="status">{{ t(status === 'error' ? 'Не удалось загрузить отчёты.' : 'Загрузка…') }}</div>
  </NativeReportDialog>
</template>

<style scoped>
div { padding: 10px; overflow: auto }
label { display: grid; gap: 5px }
input { font: inherit; min-width: 0; height: 26px; padding: 2px 6px; border: 1px solid var(--ui-line); border-radius: 3px }
p { margin: 8px 0 0; color: var(--ui-muted) }
</style>
