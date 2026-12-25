<script setup lang="ts">
import type { RunInfo, RunRequest, RunResult } from '#shared/nativeReportRun'

const props=defineProps<{ report:{id:number,name:string|null}, action:RunRequest['action'] }>()
const emit=defineEmits<{close:[],done:[string]}>()
const {t}=useUiLanguage()
const path='/api/native-report-run'
const query={id:props.report.id}
const title={send:'Отправить отчёт',enable:'Включить отчёт',disable:'Отключить отчёт'}[props.action]
const info=shallowRef<RunInfo>()
const saving=ref(false)
const warning=ref('')
const terminal=ref(false)
const messages:Record<RunResult['status'],string>={
  enabled:'Отчёт включён.',disabled:'Отчёт отключён.',accepted:'Отчёт принят почтовым сервером.',
  empty:'Условие отправки не выполнено. Письмо не отправлено.',
  unavailable:'Проверьте SMTP и список разрешённых получателей.',
  failed:'Почтовый сервер не принял отчёт.',partial:'Отчёт принят только для части получателей.',
  unknown:'Результат отправки неизвестен. Проверьте почту перед повтором.',
  unarchived:'Письмо принято, но сохранить отчёт в архив не удалось.',
}
onMounted(async()=>{
  try {
    info.value=await $fetch<RunInfo>(path,{query,retry:0,cache:'no-store'})
    if (!info.value.ready && props.action!=='disable') warning.value=messages.unavailable
    if ((props.action==='enable' && info.value.enabled) || (props.action==='disable' && !info.value.enabled))
      warning.value='Отчёт или права изменились. Отмените правку и обновите список.'
  } catch { warning.value='Не удалось загрузить настройки отчёта.' }
})
async function run() {
  if (!info.value || saving.value || terminal.value || warning.value) return
  saving.value=true
  try {
    const result=await $fetch<RunResult>(path,{method:'POST',retry:0,body:{...query,action:props.action,revision:info.value.revision}})
    if (['accepted','enabled','disabled'].includes(result.status)) emit('done',messages[result.status])
    else warning.value=messages[result.status]
  } catch(e) {
    warning.value=[403,409].includes((e as {statusCode?:number}).statusCode ?? 0)
      ? 'Отчёт или права изменились. Отмените правку и обновите список.'
      : props.action==='send' ? messages.unknown : 'Не удалось сохранить изменения.'
  } finally { saving.value=false; terminal.value=true }
}
</script>

<template>
  <NativeReportDialog :title="title" :confirm="title" :report="report" :dirty="!!info && !warning && !terminal" :saving="saving"
    :warning="warning" @save="run" @close="emit('close')">
    <p v-if="!info && !warning" role="status">{{ t('Загрузка…') }}</p>
    <template v-if="info">
      <p>{{ t(action==='send' ? 'Отправить сейчас без изменения расписания и архива?' :
        action==='enable' ? 'Начать отправку по сохранённому расписанию?' : 'Остановить отправку по расписанию?') }}</p>
      <p v-if="action!=='disable' && info.recipients.length">{{ info.recipients.join(', ') }}</p>
    </template>
  </NativeReportDialog>
</template>
<style scoped>
p { margin: 10px 12px; overflow-wrap: anywhere }
p + p { margin-top: 0; color: var(--ui-muted) }
</style>
