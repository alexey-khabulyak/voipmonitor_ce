<script setup lang="ts">
import { nativeReportCreate } from '#shared/nativeReports'
import type { NativeActions } from '#shared/access'

const props = defineProps<{ policy: NonNullable<NativeActions['reportCreate']> }>()
const emit = defineEmits<{ created: [], cancel: [] }>()
const { t } = useUiLanguage()
const form = reactive({
  name: '', email: '', days: 1, time: '00:01',
  private: props.policy.privateOnly, useRestrictions: !props.policy.admin,
})
const saving = ref(false)
const warning = ref('')
const vFocus = { mounted(input:HTMLInputElement) { input.focus() } }
async function submit() {
  if (saving.value) return
  const parsed = nativeReportCreate.safeParse(form)
  if (!parsed.success) {
    warning.value = parsed.error.issues[0]?.path[0] === 'name'
      ? 'Введите от 1 до 255 символов. Используйте буквы, цифры, пробелы и простые знаки препинания.'
      : 'Проверьте описание, адрес получателя, период и время.'
    return
  }
  saving.value = true
  try {
    await $fetch('/api/native-reports', {method:'POST', query:{view:'definitions'}, body:parsed.data, retry:0})
    emit('created')
  } catch {
    warning.value = 'Не удалось подтвердить создание. Обновите список перед повторной попыткой.'
  } finally { saving.value = false }
}
</script>

<template>
  <form class="new-report" :aria-label="t('Новый отчёт RTP')" @submit.prevent="submit" @input="warning = ''" @keydown.esc="!saving && emit('cancel')">
    <fieldset :disabled="saving">
      <label>{{ t('Описание') }}<input v-model="form.name" v-focus required maxlength="255" /></label>
      <label>{{ t('Адрес получателя') }}<input v-model.trim="form.email" type="email" required maxlength="254" /></label>
      <label>{{ t('Период, дней') }}<input v-model.number="form.days" type="number" min="1" max="365" required /></label>
      <label>{{ t('Время запуска') }}<input v-model="form.time" type="time" required /></label>
    </fieldset>
    <div class="options">
      <label><input v-model="form.private" type="checkbox" :disabled="saving || policy.privateOnly" />{{ t('Частный') }}</label>
      <label v-if="policy.admin"><input v-model="form.useRestrictions" type="checkbox" :disabled="saving" />{{ t('Применять ограничения владельца') }}</label>
      <span>{{ t('Отчёт будет отключён. Письма отправляться не будут.') }}</span>
      <div>
        <button class="action primary" :disabled="saving">{{ t('Создать') }}</button>
        <button class="action" type="button" :disabled="saving" @click="emit('cancel')">{{ t('Отмена') }}</button>
      </div>
    </div>
    <div v-if="warning" role="alert">{{ t(warning) }}</div>
  </form>
</template>

<style scoped>
.new-report { flex: none; padding: 8px 10px; font-size: 12px; border-bottom: 1px solid var(--ui-line) }
fieldset { display: grid; grid-template-columns: 2fr 2fr 1fr 1fr; gap: 8px; min-width: 0; border: 0; padding: 0; margin: 0 }
fieldset label { min-width: 0; display: grid; gap: 3px }
fieldset input { min-width: 0; height: 27px; padding: 2px 5px; font: inherit; background: white; border: 1px solid var(--ui-line); border-radius: 3px }
.options, .options label, .options div { display: flex; align-items: center; gap: 5px }
.options { flex-wrap: wrap; gap: 6px 12px; margin-top: 8px }
.options span { color: var(--ui-muted) }
.options div { margin-left: auto }
[role=alert] { color: #b82f43; margin-top: 5px }
@container (max-width: 780px) {
  fieldset { grid-template-columns: repeat(2, minmax(0, 1fr)) }
}
@container (max-width: 480px) {
  fieldset label:nth-child(-n+2) { grid-column: 1 / -1 }
}
</style>
