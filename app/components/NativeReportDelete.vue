<script setup lang="ts">
import type { ReportDeletePreview } from '#shared/nativeReports'

const props = defineProps<{report:{id:number,name:string|null}}>()
const emit = defineEmits<{ close:[], deleted:[] }>()
const { t } = useUiLanguage()
const saving = ref(false)
const warning = ref('')
const query = {id:props.report.id}
const { data, status } = useFetch<ReportDeletePreview>('/api/native-report-delete', {
  query, server:false, retry:0, cache:'no-store', getCachedData:()=>undefined,
})
const current = computed(() => status.value === 'success' && data.value?.name === props.report.name)
async function remove() {
  if (saving.value || warning.value || !current.value || !data.value) return
  const {revision,deliveries} = data.value
  saving.value = true
  try {
    await $fetch('/api/native-report-delete', {method:'POST', query, body:{revision,deliveries}, retry:0})
    emit('deleted')
  } catch {
    warning.value = 'Не удалось подтвердить удаление. Закройте окно и обновите список.'
  } finally { saving.value = false }
}
</script>

<template>
  <NativeReportDialog title="Удалить отчёт" confirm="Удалить" :report="report" :saving="saving" :dirty="current && !warning"
    :warning="warning" @save="remove" @close="emit('close')">
    <div v-if="current && data">
      <strong>{{ report.name || report.id }}</strong>
      <p>{{ t('История отправок') }} · {{ data.deliveries }}</p>
      {{ t(data.deliveries ? 'Удалить отчёт вместе с историей отправок? Восстановить их будет нельзя.' : 'Удалить отчёт? Восстановить его будет нельзя.') }}
    </div>
    <div v-else role="status">{{ t(status === 'pending' || status === 'idle' ? 'Загрузка…' : 'Отчёт или права изменились. Закройте окно и обновите список.') }}</div>
  </NativeReportDialog>
</template>

<style scoped>
div { padding: 10px; overflow: auto; overflow-wrap: anywhere }
p { margin: 8px 0; color: var(--ui-muted) }
</style>
