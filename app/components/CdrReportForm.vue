<script setup lang="ts">
import { RefreshCw } from '@lucide/vue'
import { reportRange, subscriber, type ReportFilters } from '#shared/cdrTemplates'

const { t } = useUiLanguage()
const { identity } = useAccess()
const { zone, zoneLabel } = useTimeZone()
const props = defineProps<{ busy: boolean }>()
const emit = defineEmits<{
  apply: [filters: { from: string, to: string, number: string, sip: ReportFilters['sip'] }]
  reset: []
  edit: []
}>()
const defaults = () => ({ hours: 24, sip: 'all' as ReportFilters['sip'], number: '' })
const filters = reactive(defaults())
const { from, to, selectedPeriod, periodError } = useJournalPeriod(filters, zone)
const error = ref('')
function snapshot(): ReportFilters | undefined {
  if (props.busy) return
  const period = selectedPeriod()
  error.value = ''
  if (!period) return
  if (!subscriber.safeParse(filters.number).success) {
    error.value = 'В номере допустимы цифры и знаки + * # -'
    return
  }
  if (period.hours == null && Date.parse(period.to) - Date.parse(period.from) > 31 * 86400000) {
    error.value = 'Выберите интервал до 31 дня.'
    return
  }
  return { period, number: filters.number, sip: filters.sip }
}
function submit({ period, number, sip }: ReportFilters) {
  emit('apply', { ...reportRange(period), number, sip })
}
function apply() {
  const values = snapshot()
  if (values) submit(values)
}
function restore(values: ReportFilters) {
  const { period, number, sip } = values
  Object.assign(filters, { hours: period.hours ?? 0, number, sip })
  from.value = period.from ? wallTime(Date.parse(period.from), zone.value) : ''
  to.value = period.to ? wallTime(Date.parse(period.to), zone.value) : ''
  error.value = periodError.value = ''
  submit(values)
}
defineExpose({ snapshot, restore, apply })
function reset() {
  Object.assign(filters, defaults())
  from.value = to.value = ''
  emit('reset')
  apply()
}
onMounted(apply)
</script>

<template>
  <form class="vm-bar" @submit.prevent="apply" @input="periodError = error = ''; emit('edit')">
    <select v-model="filters.hours" class="control" :aria-label="t('Период')">
      <option :value="1">{{ t('Последний час') }}</option><option :value="24">{{ t('За 24 часа') }}</option>
      <option :value="168">{{ t('За 7 дней') }}</option><option :value="720">{{ t('За 30 дней') }}</option>
      <option :value="0">{{ t('Интервал…') }}</option>
    </select>
    <span v-if="identity?.numberMask" class="masked" :title="t('Поиск и сортировка по номерам и скрытым полям отключены.')">{{ t('Номера скрыты') }}</span>
    <input v-else v-model.trim="filters.number" type="search" class="control" maxlength="40"
      :aria-label="t('Номер')" :placeholder="t('Номер или часть номера')">
    <select v-model="filters.sip" class="control" :aria-label="t('Ответ SIP')">
      <option value="all">{{ t('Все ответы SIP') }}</option>
      <option v-for="code in [2,3,4,5,6]" :key="code" :value="String(code)">{{ code }}xx</option>
    </select>
    <slot />
    <button class="action primary" :disabled="busy"><RefreshCw :size="13" />{{ t('Применить') }}</button>
    <button type="button" class="action" :disabled="busy" @click="reset">{{ t('Сбросить') }}</button>
    <template v-if="!filters.hours">
      <label>{{ t('С') }} <input v-model="from" required class="control" type="datetime-local" step="1"></label>
      <label>{{ t('До') }} <input v-model="to" required class="control" type="datetime-local" step="1"></label>
      {{ zoneLabel }} {{ t('· конец не включён') }}
    </template>
  </form>
  <p v-if="periodError || error" class="vm-bar failed" role="alert">{{ t(periodError || error) }}</p>
</template>

<style scoped>
.masked { font-size: 12px; color: var(--ui-muted) }
form .control { width: auto }
form label { display: flex; align-items: center; gap: 5px; font-size: 12px }
form input[type=search] { width: 184px }
.vm-bar.failed { color: #bb3447 }
@container (max-width: 890px) {
  form input[type=search] { flex: 1; min-width: 135px }
}
</style>
