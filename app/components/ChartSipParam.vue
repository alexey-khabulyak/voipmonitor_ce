<script setup lang="ts">
import { X } from '@lucide/vue'
import { sipMetric } from '~/lib/chart-preferences'
import { groupKey } from '#shared/cdrCharts'
import type { ChartSeries } from '~/lib/chart-series'

const props = defineProps<{ rows: ChartSeries[], index: number, codes: number[] }>()
const emit = defineEmits<{ apply: [code: number], close: [] }>()
const { t } = useUiLanguage()
const current = props.rows[props.index]?.metric
const draft = ref(typeof current === 'number' ? String(current) : '')
const used = (code: number) => props.rows.some((row, i) => i !== props.index && row.metric === code &&
  groupKey(row.groups) === groupKey(props.rows[props.index]?.groups))
const suggestions = computed(() => props.codes.filter(code => !used(code)))
const error = ref('')
function apply() {
  const parsed = sipMetric.safeParse(Number(draft.value))
  if (!/^\d{3}$/.test(draft.value) || !parsed.success) error.value = 'Введите код SIP от 100 до 699.'
  else if (used(parsed.data)) error.value = 'Ряд с таким кодом SIP уже есть.'
  else emit('apply', parsed.data)
}
</script>

<template>
  <Dialog visible modal class="compact-ui vm-dialog sip-dialog" :draggable="false" :header="t('Ответы SIP')"
          :style="{ width: '340px' }" :pt="{ mask: { class: 'vm-mask' } }" @update:visible="emit('close')"
          :close-button-props="{ 'aria-label': t('Закрыть'), severity: 'secondary', text: true }">
    <template #closeicon><X :size="16" /></template>
    <form @submit.prevent="apply">
      <label>
        {{ t('Код ответа SIP (Param)') }}
        <input v-model="draft" class="control" autofocus inputmode="numeric" autocomplete="off" list="chart-sip-codes"
               placeholder="100–699" :aria-invalid="!!error" @input="error = ''" @focus="($event.target as HTMLInputElement).select()">
      </label>
      <datalist id="chart-sip-codes">
        <option v-for="code of suggestions" :key="code" :value="code" />
      </datalist>
      <p v-if="error" role="alert" class="failed">{{ t(error) }}</p>
      <p v-else>{{ t('Число CDR с этим кодом последнего ответа SIP в каждом интервале.') }}</p>
      <footer>
        <button type="button" class="action" @click="emit('close')">{{ t('Отмена') }}</button>
        <button class="action primary">{{ t('Применить') }}</button>
      </footer>
    </form>
  </Dialog>
</template>

<style scoped>
form { display: grid; gap: 9px; padding: 12px }
label { display: grid; gap: 4px; color: var(--ui-label) }
p { color: var(--ui-muted); font-size: 12px }
footer { display: flex; justify-content: flex-end; gap: 6px }
</style>
