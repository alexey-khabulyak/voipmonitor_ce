<script setup lang="ts" generic="T extends JournalColumn">
import { ChevronUp, ChevronDown, X } from '@lucide/vue'
import type { JournalColumn } from '~/utils/cdrColumns'

const { t } = useUiLanguage()
const props = defineProps<{ defaults: () => T[], title?: string }>()
const visible = defineModel<boolean>('visible', { required: true })
const columns = defineModel<T[]>({ required: true })
const draft = ref([]) as Ref<T[]>
watch(visible, open => {
  if (open) draft.value = columns.value.map(c => ({ ...c }))
})
function move(index: number, step: number) {
  const [col] = draft.value.splice(index, 1)
  draft.value.splice(index + step, 0, col!)
}
function apply() {
  if (!draft.value.some(c => c.visible)) return
  columns.value = draft.value
  visible.value = false
}
</script>

<template>
  <Dialog v-model:visible="visible" modal class="compact-ui vm-dialog" :header="t(props.title ?? 'Столбцы журнала')"
          :pt="{ mask: { class: 'vm-mask' }, footer: { style: 'padding: 0' } }" :style="{ width: '420px' }"
          :close-button-props="{ 'aria-label': t('Закрыть'), severity: 'secondary', text: true }">
    <template #closeicon><X :size="16" /></template>
    <form id="columns" @submit.prevent="apply">
      <div class="line labels"><span>{{ t('Показывать') }}</span><span>{{ t('Ширина, px') }}</span><span>{{ t('Порядок') }}</span></div>
      <div v-for="(col, i) in draft" :key="col.key" class="line">
        <label><input v-model="col.visible" type="checkbox" class="accent-blue-600">{{ t(col.label) }}</label>
        <input v-model.number="col.width" type="number" class="control" required min="50" max="600"
               :aria-label="t('Ширина ·') + ' ' + t(col.label)">
        <div>
          <button type="button" class="action" :aria-label="t('Выше ·') + ' ' + t(col.label)" :disabled="!i" @click="move(i, -1)">
            <ChevronUp :size="15" />
          </button>
          <button type="button" class="action" :aria-label="t('Ниже ·') + ' ' + t(col.label)" :disabled="i === draft.length - 1" @click="move(i, 1)">
            <ChevronDown :size="15" />
          </button>
        </div>
      </div>
    </form>
    <template #footer>
      <div class="actions">
        <button class="action" @click="draft = props.defaults()">{{ t('Сбросить') }}</button>
        <button class="action" @click="visible = false">{{ t('Отмена') }}</button>
        <button class="action primary" form="columns" :disabled="!draft.some(c => c.visible)">{{ t('Применить') }}</button>
      </div>
    </template>
  </Dialog>
</template>

<style scoped>
.line { display: grid; grid-template-columns: minmax(0, 1fr) 74px 64px; align-items: center; padding: 2px 8px; gap: 7px; border-bottom: 1px solid var(--ui-line) }
.labels { position: sticky; top: 0; background: var(--ui-heading); color: var(--ui-label); font-size: 12px; font-weight: 600; padding-block: 6px }
label, .actions, .line div { display: flex; align-items: center; gap: 6px }
label { cursor: pointer; min-height: 28px }
.line input.control { width: 100%; padding-inline: 5px }
.line .action { width: 29px; padding: 0 }
.actions { padding: 6px 8px; width: 100%; background: var(--ui-toolbar); border-top: 1px solid var(--ui-line) }
.actions button:first-child { margin-right: auto }
@media (max-width: 400px) {
  .line { padding-inline: 5px; gap: 4px; font-size: 11.5px }
  .line .control { height: 32px }
}
</style>
