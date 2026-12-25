<script setup lang="ts">
import { summaryValue } from '#shared/cdrSummary'
import { Bookmark, Pencil, Trash2, X } from '@lucide/vue'
import { maxGroups, sameName, templateFilter, templateName,
  type CdrTemplate, type TemplateValues } from '#shared/cdrTemplates'
import type { CdrSearch } from '#shared/cdrSearch'

const { t } = useUiLanguage()
const { groupLabel, load:loadDirectoryOptions } = useDirectoryOptions()
onMounted(loadDirectoryOptions)
const props = defineProps<{
  current?: TemplateValues, active: CdrTemplate[], sensitive: boolean, periodValid: boolean
}>()
const emit = defineEmits<{ close: [], apply: [items: CdrTemplate[]], quick: [values: CdrSearch] }>()
const { formatTime, zoneLabel } = useTimeZone()
const { items, pending, failure, invalid, load, save:write, rights } = useSavedTemplates<CdrTemplate>('cdr')
const selected = ref<string[]>([])
const name = ref('')
const error = ref('')
const notice = ref('')
const editing = shallowRef<CdrTemplate>()
const deleting = shallowRef<CdrTemplate>()
const replace = ref(false)
const nameInput = ref<HTMLInputElement>()
const quick = [
  [t('Ошибки SIP'), { codeRule: '4%,5%,6%' }], [t('Без RTP'), { rtpA: 'absent', rtpB: 'absent' }],
  [t('Потери A → B'), { rtpALossMin: '0.001' }], [t('Потери B → A'), { rtpBLossMin: '0.001' }],
  [t('Разговор до 10 с'), { talkMax: '10' }],
] as const
const canSave = computed(() => !!props.current && templateFilter.safeParse(props.current).success)
const checked = computed(() => items.value.filter(t => selected.value.includes(t.name)))
const validSelection = computed(() => checked.value.length > 0 && checked.value.length <= maxGroups)

onMounted(async () => {
  await load()
  selected.value = props.active.filter(t => items.value.some(item =>
    item.name === t.name && JSON.stringify(item.values) === JSON.stringify(t.values)
  )).map(t => t.name)
  if (invalid.value) notice.value = t('Пропущено несовместимых шаблонов —') + ' ' + invalid.value
})

function describe(values: TemplateValues) {
  const { number, sip, ...rest } = values
  const parts: string[] = []
  if (rest.hours != null) parts.push(({1:t('За час'),24:t('За 24 часа'),168:t('За 7 дней'),720:t('За 30 дней')} as Record<number,string>)[rest.hours]!)
  else {
    const time = (v: string) => formatTime(Date.parse(v), true)
    parts.push(time(rest.from) + ' — ' + time(rest.to) + ' ' + zoneLabel.value)
  }
  if (number) parts.push(t('Номер') + ' ' + number)
  if (sip !== 'all') parts.push('SIP ' + sip + 'xx')
  for (const [k,v] of Object.entries(rest)) {
    if (k === 'hours' || k === 'from' || k === 'to') continue
    const label = t(searchLabels[k as keyof CdrSearch])
    if (k === 'onlyConnected' || k === 'onlyCdrWithRtp') { parts.push(label); continue }
    const stream = k === 'rtpA' || k === 'rtpB'
    parts.push(label + ' ' + (stream ? (v === 'present' ? t('есть') : t('нет')) : groupLabel(k,String(v)) ?? summaryValue(k, String(v), t)))
  }
  return parts.join(' · ')
}

function cancel() {
  name.value = error.value = notice.value = ''
  editing.value = deleting.value = undefined
  replace.value = false
}
function edit(item: CdrTemplate) {
  cancel()
  editing.value = item
  name.value = item.name
  nameInput.value?.focus()
  nameInput.value?.select()
}
async function save() {
  const parsed = templateName.safeParse(name.value)
  if (!parsed.success) { error.value = t('Введите название до 64 символов.'); return }
  const old = editing.value
  if (items.value.some(t => t !== old && sameName(t.name, parsed.data))) {
    error.value = t('Такое название уже есть.')
    return
  }
  const values = old && !replace.value ? old.values : props.current
  if (!values || !templateFilter.safeParse(values).success) return
  const item = { name: parsed.data, values: { ...values } }
  if (!await write(old ? items.value.map(t => t === old ? item : t) : [...items.value, item])) return
  if (old) selected.value = selected.value.map(v => v === old.name ? item.name : v)
  cancel()
  notice.value = t('Сохранено «{name}»', { name: item.name })
}
async function remove(item: CdrTemplate) {
  if (!await write(items.value.filter(t => t !== item))) return
  selected.value = selected.value.filter(v => v !== item.name)
  cancel()
  notice.value = t('Шаблон удалён')
}
</script>

<template>
  <Dialog visible modal class="compact-ui vm-dialog" :style="{ width: '590px' }" aria-labelledby="templates-title"
          :pt="{ mask: { class: 'vm-mask' }, footer: { style: 'padding: 0' } }"
          :close-button-props="{ 'aria-label': t('Закрыть'), severity: 'secondary', text: true }"
          @update:visible="emit('close')">
    <template #header><h2 id="templates-title" class="p-dialog-title"><Bookmark :size="15" />{{ t('Шаблоны CDR') }}</h2></template>
    <template #closeicon><X :size="16" /></template>
    <div class="heading">{{ t('Быстрые фильтры') }}</div>
    <div class="quick">
      <button v-for="[label, values] in quick" :key="label" class="action" :disabled="!periodValid"
              @click="emit('quick', values)">{{ label }}</button>
    </div>
    <p>{{ t('Заменяют условия поиска') }} {{ active.length ? t('и выбирают последние 24 часа') : t('в выбранном периоде') }}.</p>
    <div class="heading">{{ editing ? t('Изменить шаблон') : t('Сохранить текущие условия') }}</div>
    <p v-if="!rights.create && !editing">{{ t('Только чтение') }}</p>
    <form v-else-if="canSave || editing" @submit.prevent="save">
      <div class="row">
        <input ref="nameInput" v-model="name" class="control" maxlength="64" :aria-label="t('Название шаблона')"
               :placeholder="t('Название шаблона')" autocomplete="off" @input="error = ''">
        <button v-if="editing" class="action" type="button" @click="cancel">{{ t('Отмена') }}</button>
        <button class="action primary" :disabled="pending">{{ editing ? t('Сохранить') : t('Создать') }}</button>
      </div>
      <label v-if="editing && canSave">
        <input v-model="replace" type="checkbox"> {{ t('Заменить условия шаблона текущими') }}
      </label>
      <p v-if="editing && !replace">{{ describe(editing.values) }}</p>
      <p v-else-if="current">{{ describe(current) }}</p>
    </form>
    <p v-else-if="sensitive">{{ t('Чтобы сохранить шаблон, уберите последовательность DTMF.') }}</p>
    <p v-else-if="active.length">{{ t('Для сохранения откройте один шаблон или сбросьте объединение.') }}</p>
    <p v-else>{{ t('Проверьте номер и период в журнале.') }}</p>
    <template v-if="active.length">
      <div class="heading">{{ t('Условия объединения') }}</div>
      <p v-for="item in active" :key="item.name" class="active-group">
        <strong>{{ item.name }}</strong> · {{ describe(item.values) }}
      </p>
    </template>
    <div class="heading">{{ t('Мои шаблоны ·') }} {{ items.length }}</div>
    <p v-if="!items.length && !pending && !failure" class="empty">{{ t('Сохранённые шаблоны появятся здесь.') }}</p>
    <div v-for="item in items" :key="item.name" class="item">
      <input v-model="selected" type="checkbox" :value="item.name" :aria-label="t('Выбрать ·') + ' ' + item.name"
             :disabled="!selected.includes(item.name) && checked.length >= maxGroups">
      <button class="open" :title="describe(item.values)" :aria-label="t('Применить ·') + ' ' + item.name"
              @click="emit('apply', [item])">
        <strong>{{ item.name }}</strong><span>{{ describe(item.values) }}</span>
      </button>
      <button v-if="rights.edit" class="action icon" :aria-label="t('Изменить ·') + ' ' + item.name" :title="t('Изменить')" @click="edit(item)"><Pencil :size="14" /></button>
      <button v-if="rights.remove" class="action icon" :aria-label="t('Удалить ·') + ' ' + item.name" :title="t('Удалить')"
              @click="cancel(); deleting = item"><Trash2 :size="14" /></button>
      <div v-if="deleting === item" class="confirm">
        {{ t('Удалить шаблон?') }}
        <button class="action" @click="cancel">{{ t('Отмена') }}</button>
        <button class="action failed" :disabled="pending" @click="remove(item)">{{ t('Удалить') }}</button>
      </div>
    </div>
    <template #footer>
      <div class="footer">
        <p v-if="error || failure" role="alert" class="failed">{{ error || t(failure) }}</p>
        <p v-else-if="notice" role="status">{{ notice }}</p>
        <div class="row">
          <span>{{ checked.length ? t('Выбрано') + ' ' + checked.length + ' ' + t('из') + ' ' + maxGroups : t('Нажмите название или отметьте несколько для ИЛИ.') }}</span>
          <button class="action primary" :disabled="!validSelection" @click="emit('apply', checked)">
            {{ checked.length > 1 ? t('Применить ИЛИ') : t('Применить') }}
          </button>
        </div>
      </div>
    </template>
  </Dialog>
</template>

<style scoped>
h2, .row, .quick, label, .confirm { display: flex; align-items: center; gap: 6px }
.heading { padding: 5px 10px; background: var(--ui-heading); color: var(--ui-label); border-block: 1px solid var(--ui-line); font-size: 12px; font-weight: 600 }
.heading:first-child { border-top: 0 }
.quick, .row { padding: 7px 10px }
.quick { flex-wrap: wrap }
.row { justify-content: space-between }
.row .control { flex: 1; min-width: 0 }
p, label, .footer span { font-size: 12px; color: var(--ui-muted); overflow-wrap: anywhere }
p, label { padding: 0 10px 7px }
.active-group { padding-top: 6px }
.empty { padding-block: 14px; text-align: center }
.item { display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto; padding: 5px 10px; gap: 6px; align-items: center; border-bottom: 1px solid var(--ui-line) }
.item:hover { background: var(--ui-toolbar) }
.open { text-align: left; min-width: 0 }
.open strong, .open span { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis }
.open span { color: var(--ui-muted); font-size: 12px }
.open strong { color: #1551ac; font-weight: 600 }
.action.icon { width: 28px; padding: 0 }
.confirm { grid-column: 2 / -1; flex-wrap: wrap; font-size: 12px }
.footer { width: 100%; background: var(--ui-toolbar); border-top: 1px solid var(--ui-line) }
.footer p { padding: 6px 10px 0 }
input[type=checkbox] { accent-color: #215cd9; cursor: pointer }
@media (max-width: 690px) {
  .row .control { height: 34px }
  .action.icon { width: 34px }
  .item { padding-inline: 7px }
}
</style>
