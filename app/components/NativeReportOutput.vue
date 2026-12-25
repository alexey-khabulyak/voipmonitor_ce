<script setup lang="ts">
import { outputChange, outputPatch, type OutputColumn, type ReportOutput, type OutputValues } from '#shared/nativeReportOutput'

const props = defineProps<{ report: {id:number,name:string|null} }>()
const emit = defineEmits<{ close:[], saved:[] }>()
const { t } = useUiLanguage()
const query = {id:props.report.id}
const path = '/api/native-report-output'
const original = shallowRef<ReportOutput>()
const form = ref<OutputValues>()
const saving = ref(false)
const warning = ref('')
const patch = computed(() => original.value && form.value ? outputPatch(original.value.values,form.value) : {})
const locked = (key:OutputColumn) => !original.value?.fields.includes(key)
function optionalNumber(event:Event) {
  const input=event.target as HTMLInputElement
  return input.value==='' ? null : input.valueAsNumber
}
onMounted(async()=>{
  try {
    const result=await $fetch<ReportOutput>(path,{query,retry:0})
    original.value=result
    form.value={...result.values}
  } catch { warning.value='Не удалось загрузить настройки отчёта.' }
})
async function save() {
  const data=original.value
  if (!data || !form.value || saving.value || !Object.keys(patch.value).length) return
  const parsed=outputChange.safeParse({revision:data.revision,patch:patch.value})
  if (!parsed.success) {
    warning.value='Проверьте числа и текст заметки. Разметка и эмодзи не поддерживаются.'
    return
  }
  saving.value=true
  warning.value=''
  try {
    await $fetch(path,{method:'PUT',query,body:parsed.data,retry:0})
    emit('saved')
  } catch (e) {
    warning.value=[403,409].includes((e as {statusCode?:number}).statusCode ?? 0)
      ? 'Отчёт или права изменились. Отмените правку и обновите список.'
      : 'Не удалось сохранить изменения.'
  } finally { saving.value=false }
}
</script>

<template>
  <NativeReportDialog title="Вывод отчёта" :report="report" :dirty="!!Object.keys(patch).length" :saving="saving"
    :warning="warning" @save="save" @close="emit('close')">
    <fieldset v-if="form && original" :disabled="saving" @input="warning = ''">
      <label v-if="'send_if' in form" class="pair">{{ t('Отправлять отчёт') }}
        <select v-model="form.send_if" name="send_if" :disabled="locked('send_if')">
          <option :value="0">{{ t('Есть совпадения') }}</option>
          <option :value="1">{{ t('Нет совпадений') }}</option>
          <option :value="2">{{ t('В обоих случаях') }}</option>
        </select>
      </label>
      <label v-if="'cdr_report_in_attachment' in form">
        <input v-model="form.cdr_report_in_attachment" type="checkbox" name="cdr_report_in_attachment"
          :true-value="1" :false-value="0" :disabled="locked('cdr_report_in_attachment')" />
        {{ t([17,50].includes(original.type) ? 'Отчёт во вложении' : 'CDR во вложении') }}
      </label>
      <label v-if="'csv_attachment_format' in form" class="pair">{{ t('Формат вложения') }}
        <select v-model="form.csv_attachment_format" name="csv_attachment_format"
          :disabled="locked('csv_attachment_format') || form.cdr_report_in_attachment!==1">
          <option :value="null">—</option>
          <option value="csv_plain">CSV</option>
          <option value="csv_zip">CSV (ZIP)</option>
          <option value="ods">ODS (LibreOffice Calc)</option>
        </select>
      </label>
      <label v-if="'cdr_report_max_lines_in_body' in form" class="pair">{{ t('Макс. строк CDR в письме') }}
        <input name="cdr_report_max_lines_in_body" type="number" min="0" max="2147483647" :value="form.cdr_report_max_lines_in_body"
          :disabled="locked('cdr_report_max_lines_in_body')" @input="form.cdr_report_max_lines_in_body = optionalNumber($event)" />
      </label>
      <label v-if="'maximum_oldest_cdr_hour' in form" class="pair">{{ t('Макс. возраст CDR, ч') }}
        <input name="maximum_oldest_cdr_hour" type="number" min="0" max="168" :value="form.maximum_oldest_cdr_hour"
          :disabled="locked('maximum_oldest_cdr_hour')" @input="form.maximum_oldest_cdr_hour = optionalNumber($event)" />
      </label>
      <label v-if="'maximum_oldest_cdr_min' in form" class="pair">{{ t('Макс. возраст CDR, мин') }}
        <input name="maximum_oldest_cdr_min" type="number" min="0" max="60" :value="form.maximum_oldest_cdr_min"
          :disabled="locked('maximum_oldest_cdr_min')" @input="form.maximum_oldest_cdr_min = optionalNumber($event)" />
      </label>
      <label v-if="'disable_hyperlinks' in form">
        <input v-model="form.disable_hyperlinks" type="checkbox" name="enable_hyperlinks"
          :true-value="0" :false-value="1" :disabled="locked('disable_hyperlinks')" />{{ t('Включить гиперссылки') }}
      </label>
      <label v-if="'note' in form" class="note">{{ t('Заметка') }}
        <textarea name="note" :value="form.note ?? ''" :disabled="locked('note')" maxlength="65535" rows="3"
          @input="form.note = ($event.target as HTMLTextAreaElement).value || null" />
      </label>
      <label v-if="'add_note2email' in form">
        <input v-model="form.add_note2email" type="checkbox" name="add_note2email"
          :true-value="1" :false-value="0" :disabled="locked('add_note2email')" />{{ t('Добавить заметку в письмо') }}
      </label>
      <small>{{ t('Отчёт останется отключённым. Письмо не отправляется.') }}</small>
    </fieldset>
    <p v-else-if="!warning" role="status">{{ t('Загрузка…') }}</p>
  </NativeReportDialog>
</template>

<style scoped>
fieldset { min-height: 0; min-width: 0; overflow: auto; margin: 0; border: 0; padding: 10px 12px }
label { display: flex; align-items: center; gap: 6px; margin-bottom: 8px }
.pair { display: grid; grid-template-columns: 1fr minmax(0, 49%) }
@media (max-width: 430px) {
  .pair:has(select) { grid-template-columns: minmax(0, 1fr); gap: 3px }
}
.note { display: grid; gap: 4px }
select, textarea, input[type=number] { width: 100%; box-sizing: border-box; min-width: 0; color: inherit; border: 1px solid var(--ui-line); padding: 4px; border-radius: 3px; font: inherit }
textarea { resize: vertical }
input[type=checkbox] { margin: 0 }
small, p { color: var(--ui-muted); font-size: 11px }
small { display: block; border-top: 1px solid var(--ui-line); padding-top: 7px }
p { margin: 10px }
</style>
