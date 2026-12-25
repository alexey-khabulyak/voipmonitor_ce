<script setup lang="ts">
import { Save } from '@lucide/vue'
import { sameName, templateName } from '#shared/cdrTemplates'
import { chartTemplateSchema, type ChartTemplate } from '~/lib/chart-templates'

const props = defineProps<{ busy: boolean, current: () => Omit<ChartTemplate, 'name'> | undefined }>()
const emit = defineEmits<{ apply: [item: ChartTemplate] }>()
const { t } = useUiLanguage()
const { identity, can } = useAccess()
const { items, pending, failure, invalid, load, save:write, rights } = useSavedTemplates<ChartTemplate>('charts')
const allowed = chartTemplateSchema(!!identity.value?.numberMask)
onMounted(load)
const name = ref('')
const selected = ref('')
const error = ref('')
const saved = ref(false)

function clearSelection() {
  selected.value = ''
  saved.value = false
  error.value = ''
}
defineExpose({ clearSelection })
function choose() {
  const item = items.value.find(item => item.name === selected.value)
  if (!item || props.busy) return
  if ((item.filters.sourceGroup || item.filters.destinationGroup || item.series?.some(row => row.groups)) && !can('directories')) {
    clearSelection()
    error.value = 'Для этого шаблона нужен доступ к справочникам.'
    return
  }
  error.value = name.value = ''
  saved.value = false
  emit('apply', item)
}
async function changeTemplate(remove:boolean) {
  const item=items.value.find(item=>item.name===selected.value)
  if(!item || pending.value || props.busy || !(remove?rights.value.remove:rights.value.edit)) return
  if(remove && !window.confirm(t('Удалить шаблон?')+' '+item.name)) return
  const nextName=name.value.trim()
  if(!remove && items.value.some(row=>row!==item && sameName(row.name,nextName))) {
    error.value='Такое название уже есть.'
    return
  }
  const next=remove?items.value.filter(row=>row!==item):items.value.map(row=>row===item?{...row,name:nextName}:row)
  if(await write(next)) {clearSelection();name.value=''}
}
async function save() {
  if (props.busy || pending.value || !name.value.trim()) return
  saved.value = false
  error.value = ''
  const current = props.current()
  if (!current) return
  if (!templateName.safeParse(name.value).success) { error.value='Введите название до 64 символов.'; return }
  const parsed = allowed.safeParse({ name:name.value,...current })
  if (!parsed.success) { error.value='Проверьте фильтры и шаг графика. Допустимо до 180 интервалов.'; return }
  if (items.value.some(item=>sameName(item.name,parsed.data.name))) { error.value='Такое название уже есть.'; return }
  if (!await write([...items.value,parsed.data])) return
  selected.value = ''
  name.value = ''
  saved.value = true
}
</script>

<template>
  <div class="vm-bar templates">
    <input v-if="rights.create || rights.edit" v-model="name" class="control" maxlength="64" :placeholder="t('Описание')" :aria-label="t('Описание')"
           :disabled="busy || pending" @input="error = ''; saved = false" @keydown.enter.prevent="save">
    <select v-model="selected" class="control" :aria-label="t('Шаблон графика')" :title="selected || t('Шаблон графика')"
            :disabled="busy || pending || !items.length" @change="choose">
      <option disabled value="">{{ t('Шаблоны') }}</option>
      <option v-for="item in items" :key="item.name" :value="item.name">{{ item.name }}</option>
    </select>
    <button v-if="selected && rights.edit" class="action" :disabled="busy || pending || name.trim()===selected || !templateName.safeParse(name).success" @click="changeTemplate(false)">{{ t('Переименовать') }}</button>
    <button v-if="selected && rights.remove" class="action" :disabled="busy || pending" @click="changeTemplate(true)">{{ t('Удалить') }}</button>
    <button v-if="rights.create && name.trim()" class="action" :disabled="busy || pending" @click="save">
      <Save :size="13" />{{ t('Сохранить для всех') }}
    </button>
    <span v-if="error || failure" class="failed" role="alert">{{ t(error || failure) }}</span>
    <span v-else-if="invalid" class="failed" role="alert">{{ t('Пропущено несовместимых шаблонов —') }} {{ invalid }}</span>
    <span v-else-if="saved" role="status">{{ t('Шаблон сохранён') }}</span>
    <span v-else>{{ t('Общие шаблоны графиков') }}</span>
  </div>
</template>

<style scoped>
.templates .control { width: 210px; min-width: 0 }
.templates .failed { color: #bb3447 }
@container (max-width: 580px) {
  .templates .control { flex: 1; width: 0 }
  .templates span { flex-basis: 100% }
}
</style>
