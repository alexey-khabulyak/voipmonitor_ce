<script setup lang="ts">
import { registrationFields, registrationStates, type RegistrationConditions, type RegistrationView } from '#shared/registrations'

const props = defineProps<{
  view: RegistrationView
  conditions: RegistrationConditions
  sensors: { id: number, name: string }[]
}>()
const emit = defineEmits<{ apply: [conditions: RegistrationConditions], close: [] }>()
const { t } = useUiLanguage()
const { identity } = useAccess()
const fields = identity.value?.numberMask
  ? { source: registrationFields.source, registrar: registrationFields.registrar } : registrationFields
const draft = ref<RegistrationConditions>({ ...props.conditions })
const other = ref(!!draft.value.sensorId && !props.sensors.some(s => String(s.id) === draft.value.sensorId))
function selectSensor(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  other.value = value === 'other'
  draft.value.sensorId = other.value ? '' : value
}
function submit() {
  const pairs = Object.entries(draft.value).filter(([, value]) => value != null && value !== '')
    .map(([key, value]) => [key, String(value)])
  emit('apply', Object.fromEntries(pairs))
}
</script>

<template>
  <Dialog visible modal class="compact-ui vm-dialog" :header="t('Фильтры регистраций')" :style="{ width:'560px' }"
          :pt="{ mask:{ class:'vm-mask' } }" :draggable="false" @update:visible="emit('close')"
          :close-button-props="{ 'aria-label': t('Закрыть'), severity:'secondary', text:true }">
    <form @submit.prevent="submit">
      <p>{{ t('Все условия применяются одновременно. Текст и адреса можно указывать частично.') }}</p>
      <div class="fields">
        <label v-for="(label, field) in fields" :key="field">
          {{ t(label) }}
          <input v-model.trim="draft[field]" type="text" class="control" :name="field" maxlength="100"
                 :placeholder="field === 'source' || field === 'registrar' ? t('IP или IP:порт') : ''" />
        </label>
        <label>{{ t('Сенсор') }}
          <select class="control" name="sensor" :value="other ? 'other' : draft.sensorId || ''" @change="selectSensor">
            <option value="">{{ t('Все сенсоры') }}</option>
            <option v-for="s in sensors" :key="s.id" :value="s.id">#{{ s.id }} · {{ s.name }}</option>
            <option value="other">{{ t('Указать ID…') }}</option>
          </select>
        </label>
        <label v-if="view !== 'failed'">{{ t('Статус') }}
          <select v-model="draft.state" class="control" name="state">
            <option :value="undefined">{{ t('Все статусы') }}</option>
            <option v-for="(text, key) in registrationStates[view]" :key="key" :value="String(key)">{{ t(text) }}</option>
          </select>
        </label>
        <label v-else>{{ t('Минимум попыток') }}
          <input v-model="draft.minAttempts" class="control" name="minAttempts" type="number" inputmode="numeric"
                 min="1" max="4294967295" />
        </label>
        <label v-if="other">{{ t('ID сенсора') }}
          <input v-model="draft.sensorId" class="control" name="sensorId" type="number" inputmode="numeric" required
                 min="0" max="4294967295" />
        </label>
      </div>
      <div class="actions">
        <button type="button" class="action" @click="draft = {}; other = false">{{ t('Очистить') }}</button>
        <button type="button" class="action" @click="emit('close')">{{ t('Отмена') }}</button>
        <button class="action primary">{{ t('Применить') }}</button>
      </div>
    </form>
  </Dialog>
</template>

<style scoped>
form { padding:10px 12px; color:var(--ui-label); font-size:12px }
p { color:var(--ui-muted); margin-bottom:8px }
.fields { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px 12px }
label { min-width:0; display:grid; gap:3px; grid-template-columns:minmax(0,1fr) }
.actions { display:flex; gap:6px; justify-content:flex-end; padding-top:9px; margin-top:12px; border-top:1px solid var(--ui-line) }
.actions button:first-child { margin-right:auto }
@media (max-width:500px) {
  .fields { grid-template-columns:minmax(0,1fr) }
  .control { height:34px }
  .actions { position:sticky; bottom:0; background:white; padding-bottom:6px; gap:4px }
  .actions button { padding-inline:6px }
}
</style>
