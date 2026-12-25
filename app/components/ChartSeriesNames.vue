<script setup lang="ts">
import { X } from '@lucide/vue'
import { splitHeaderRule, validHeaderRule } from '#shared/cdrHeaders'
import { templateName } from '#shared/cdrTemplates'
import { directions, rtpSides } from '#shared/rtp'
import { metricLabel } from '~/lib/chart-preferences'
import { isRtpMetric, seriesKey, type ChartSeries } from '~/lib/chart-series'

const props = defineProps<{ row: ChartSeries, rows: ChartSeries[], index: number }>()
const emit = defineEmits<{ apply: [row: ChartSeries], close: [] }>()
const { can } = useAccess()
const { groups } = useDirectoryOptions()
const { names: headers, allowed, label: headerLabel, load } = useCdrHeaders(true)
const header = reactive(splitHeaderRule(props.row.groups?.headerRule ?? ''))
onMounted(load)
const options = computed(() => groups.value.filter(g => g.kind === 'ip'))
const sides = { sourceGroup: 'Группа IP A', destinationGroup: 'Группа IP B' } as const
const selected = reactive({ sourceGroup: props.row.groups?.sourceGroup ?? '', destinationGroup: props.row.groups?.destinationGroup ?? '' })
const { t } = useUiLanguage()
const metric = computed(() => metricLabel(props.row.metric, t))
const fields = isRtpMetric(props.row.metric) ? rtpSides : ['value'] as const
const draft = reactive({ value: '', rtpA: '', rtpB: '', ...props.row.names })
const error = ref('')
function apply() {
  const names: NonNullable<ChartSeries['names']> = {}
  for (const key of fields) {
    if (!draft[key].trim()) continue
    const parsed = templateName.safeParse(draft[key])
    if (!parsed.success) { error.value = 'Введите название до 64 символов.'; return }
    names[key] = parsed.data
  }
  const { sourceGroup, destinationGroup } = selected
  const headerRule = header.name ? header.name + ':' + header.pattern : undefined
  if (headerRule && !validHeaderRule(headerRule)) {
    error.value = 'Выберите заголовок и укажите значение или маску.'
    return
  }
  const next = { ...props.row, names: Object.keys(names).length ? names : undefined,
    groups: sourceGroup || destinationGroup || headerRule ? { headerRule, sourceGroup: sourceGroup || undefined, destinationGroup: destinationGroup || undefined } : undefined }
  if (props.rows.some((row, i) => i !== props.index && seriesKey(row) === seriesKey(next))) {
    error.value = 'Этот показатель с такими условиями уже добавлен.'
    return
  }
  emit('apply', next)
}
</script>

<template>
  <Dialog visible modal class="compact-ui vm-dialog series-names" :draggable="false"
          :header="t('Настройки ряда') + ' · ' + metric" :style="{ width: '380px' }"
          :pt="{ mask: { class: 'vm-mask' } }" @update:visible="emit('close')"
          :close-button-props="{ 'aria-label': t('Закрыть'), severity: 'secondary', text: true }">
    <template #closeicon><X :size="16" /></template>
    <form @submit.prevent="apply" @input="error = ''">
      <template v-if="can('directories')">
        <label v-for="(label, key) in sides" :key="key">
          {{ t(label) }}
          <select v-model="selected[key]" :name="key" class="control">
            <option value="">{{ t('Без фильтра') }}</option>
            <option v-if="selected[key] && !options.some(g => g.id === selected[key])" :value="selected[key]" disabled>{{ t('Группа недоступна') }}</option>
            <option v-for="g in options" :key="g.id" :value="g.id">{{ g.name }}</option>
          </select>
        </label>
        <p>{{ t('Группы этого ряда действуют вместе с общими фильтрами графика.') }}</p>
      </template>
      <template v-if="allowed && (headers.length || header.name)">
        <label>{{ t('Заголовок SIP') }}
          <select v-model="header.name" class="control" name="headerName" @change="header.pattern ||= '%'">
            <option value="">{{ t('Без фильтра') }}</option>
            <option v-if="header.name && !headers.includes(header.name)" :value="header.name" disabled>{{ header.name }}</option>
            <option v-for="name in headers" :key="name" :value="name">{{ headerLabel(name) }}</option>
          </select>
        </label>
        <label v-if="header.name">{{ t('Значение или маска') }}
          <input v-model.trim="header.pattern" name="headerRule" maxlength="255" class="control">
        </label>
      </template>
      <label v-for="(key, i) of fields" :key="key">
        {{ key === 'value' ? t('Название ряда') : directions[key] }}
        <input v-model="draft[key]" class="control" :autofocus="i === 0" maxlength="64" :placeholder="metric" autocomplete="off">
      </label>
      <p v-if="error" role="alert" class="failed">{{ t(error) }}</p>
      <p v-else>{{ t('Оставьте поле пустым, чтобы использовать название показателя.') }}</p>
      <footer>
        <button type="button" class="action" @click="emit('close')">{{ t('Отмена') }}</button>
        <button class="action primary">{{ t('Применить') }}</button>
      </footer>
    </form>
  </Dialog>
</template>

<style scoped>
form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 9px; padding: 12px }
label { display: grid; gap: 4px; color: var(--ui-label) }
input, select { width: 100%; min-width: 0 }
p { color: var(--ui-muted); font-size: 12px }
footer { display: flex; justify-content: flex-end; gap: 6px }
</style>
