<script setup lang="ts">
import type { ReportSettings, ReportSettingsChange } from '#shared/nativeReports'

const props = defineProps<{ report: {id:number,name:string|null} }>()
const emit = defineEmits<{ close:[], saved:[] }>()
const { t } = useUiLanguage()
const query = {id:props.report.id}
const path = '/api/native-report-settings'
const settings = shallowRef<ReportSettings>()
const saving = ref(false)
const warning = ref('')
const owner = ref<number|null>(null)
const isPrivate = ref(false)
const missing = computed(() => !settings.value?.users?.some(u=>u.id===settings.value?.owner))
const dirty = computed(() => settings.value && !!owner.value &&
  (owner.value!==settings.value.owner || isPrivate.value!==settings.value.private))
onMounted(async () => {
  try {
    const data = await $fetch<ReportSettings>(path,{query,retry:0})
    owner.value = data.owner
    isPrivate.value = data.private
    settings.value = data
  } catch { warning.value = 'Не удалось загрузить настройки отчёта.' }
})
async function save() {
  const data = settings.value
  if (!data || saving.value || !dirty.value || !owner.value) return
  const body:ReportSettingsChange = {revision:data.revision}
  if (owner.value!==data.owner) body.owner = owner.value
  if (isPrivate.value!==data.private) body.private = isPrivate.value
  warning.value = ''
  saving.value = true
  try {
    await $fetch(path,{method:'PUT',query,body,retry:0})
    emit('saved')
  } catch (e) {
    warning.value = [403,409].includes((e as {statusCode?:number}).statusCode ?? 0)
      ? 'Отчёт или права изменились. Отмените правку и обновите список.'
      : 'Не удалось сохранить изменения.'
  } finally { saving.value = false }
}
</script>

<template>
  <NativeReportDialog title="Владелец и приватность" :report="report" :dirty="dirty" :saving="saving" :warning="warning"
    @save="save" @close="emit('close')">
    <div v-if="settings" class="settings">
      <label v-if="settings.users" class="owner">
        {{ t('Владелец') }}
        <select v-model="owner" class="control" :disabled="saving" required>
          <option v-if="missing" :value="settings.owner" disabled>{{ settings.owner ? '#' + settings.owner : '—' }}</option>
          <option v-for="user in settings.users" :key="user.id" :value="user.id">{{ user.name }} · #{{ user.id }}</option>
        </select>
      </label>
      <label class="privacy"><input v-model="isPrivate" type="checkbox" :disabled="saving || !owner || !settings.canSetPrivate" />{{ t('Частный') }}</label>
      <p v-if="isPrivate">{{ t('Сохранённые права пользователей и групп продолжат действовать.') }}</p>
      <p v-else>{{ t('Общий отчёт и история его отправок доступны всем, у кого есть право на соответствующую вкладку.') }}</p>
    </div>
    <p v-else-if="!warning" role="status">{{ t('Загрузка…') }}</p>
  </NativeReportDialog>
</template>

<style scoped>
.settings { padding: 12px; display: grid; gap: 10px; overflow: auto }
.owner { display: grid; gap: 4px; min-width: 0 }
.owner select { width: 100%; min-width: 0; height: 28px; font: inherit }
.privacy { display: flex; align-items: center; gap: 6px }
p { color: var(--ui-muted); margin: 0; line-height: 1.45 }
[role=status] { padding: 12px }
</style>
