<script setup lang="ts">
import { Download, X } from '@lucide/vue'
import { maxSelectedCalls, type CdrField } from '#shared/cdr'
import type { CallKey, JournalQuery } from '#shared/cdrLinks'
import type { TemplateValues } from '#shared/cdrTemplates'
import type { ExportIpPolicy, RewriteList } from '#shared/ipRewrite'

const { t, language } = useUiLanguage()
const { can, identity } = useAccess()
const ipMode = ref<'raw'|'hide'>('raw')
const props = defineProps<{
  keys: CallKey[], fields: CdrField[], total: number, updated: number,
  query: JournalQuery, groups: TemplateValues[]
}>()
const emit = defineEmits<{ close: [] }>()
const { zone, zoneLabel } = useTimeZone()
const scope = ref(props.keys.length ? 'selected' : 'all')
const columns = ref('visible')
const format = ref(useProfileSettings().read('csvSeparator')==='comma' ? 'csv' : 'excel')
const count = computed(() => scope.value === 'all' ? props.total : props.keys.length)
const excess = computed(() => scope.value === 'selected' && props.keys.length > maxSelectedCalls)
const busy = ref(false)
const error = ref('')
let controller: AbortController | undefined
onBeforeUnmount(() => controller?.abort())

function close() {
  controller?.abort()
  emit('close')
}
async function download() {
  if (!count.value || busy.value || excess.value) return
  const ipPolicy:ExportIpPolicy|undefined = ipMode.value==='raw' ? undefined : 'hide'
  const { dtmfSequence, hours, from, to, page, size, ...common } = props.query
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  const filters = props.groups.length ? common : { ...common, hours, from, to }
  const options = { ipPolicy, language: language.value, zone: zone.value, columns: columns.value === 'all' ? 'all' : props.fields, format: format.value }
  const body = scope.value === 'selected'
    ? { ...options, scope: 'selected', keys: props.keys, filters: { sort: common.sort, dir: common.dir } }
    : { ...options, scope: 'all', filters, updated: props.updated, groups: props.groups.length ? props.groups : undefined }
  if (scope.value === 'all' && dtmfSequence) headers['x-cdr-dtmf'] = dtmfSequence
  const filename = 'cdr-' + scope.value + (ipPolicy ? '-ip.csv' : '.csv')
  const picker = (window as Window & {
    showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>
  }).showSaveFilePicker
  controller = new AbortController()
  const { signal } = controller
  busy.value = true
  error.value = ''
  try {
    const file = count.value > 1000 && picker ? await picker.call(window, { suggestedName: filename }) : undefined
    const response = await fetch('/api/calls/export', { method: 'POST', headers, body: JSON.stringify(body), signal })
    if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/csv')) {
      error.value = response.status === 429 ? 'Сервер занят. Повторите выгрузку позже.'
        : response.status === 413 ? 'Слишком много отметок. Уменьшите выбор или выгрузите все результаты.'
        : 'Не удалось выгрузить CSV. Повторите попытку.'
      return
    }
    if (file) {
      await response.body.pipeTo(await file.createWritable(), { signal })
    } else {
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 60000)
    }
    emit('close')
  } catch (e) {
    controller.abort()
    if ((e as Error).name !== 'AbortError') error.value = 'Не удалось сохранить CSV. Проверьте подключение и доступ к файлу.'
  } finally { busy.value = false }
}
</script>

<template>
  <Dialog visible modal class="compact-ui vm-dialog" :header="t('Экспорт CSV')" :style="{ width: '420px' }"
          :pt="{ mask: { class: 'vm-mask' }, footer: { style: 'padding: 0' } }"
          :close-button-props="{ 'aria-label': t('Закрыть'), severity: 'secondary', text: true }"
          @update:visible="close">
    <template #closeicon><X :size="16" /></template>
    <form id="cdr-export" @submit.prevent="download">
      <fieldset :disabled="busy" @change="error = ''">
        <label>{{ t('Строки') }}
          <select v-model="scope" class="control">
            <option value="selected" :disabled="!keys.length">{{ t('Выбранные ·') }} {{ keys.length }}</option>
            <option value="all" :disabled="!total">{{ t('Все по фильтру ·') }} {{ total }}</option>
          </select>
        </label>
        <label>{{ t('Столбцы') }}
          <select v-model="columns" class="control">
            <option value="visible">{{ t('Видимые ·') }} {{ fields.length }}</option>
            <option value="all">{{ t(identity?.nativeActions?.simpleCdr ? 'Все поля простого CDR' : 'Все поля CDR') }}</option>
          </select>
        </label>
        <label>{{ t('Формат') }}
          <select v-model="format" class="control">
            <option value="excel">{{ t('Excel · точка с запятой') }}</option>
            <option value="csv">{{ t('CSV · запятая') }}</option>
          </select>
        </label>
        <label v-if="!identity?.nativeActions?.simpleCdr">{{ t('IP-адреса') }}
          <select v-model="ipMode" class="control" name="ipMode">
            <option value="raw">{{ t('Без замены') }}</option>
            <option value="hide">{{ t('Скрыть все IP') }}</option>
          </select>
        </label>
      </fieldset>
      <p v-if="ipMode!=='raw'">{{ t('Текстовые поля с возможными IP будут пустыми. Телефонные номера остаются в CSV с учётом прав доступа.') }}</p>
      <p>{{ scope === 'all' ? t('Все страницы текущего поиска') : t('Отмеченные звонки со всех страниц') }} · {{ zoneLabel }} · UTF-8</p>
      <p v-if="identity?.numberMask">{{ t('Скрытые поля останутся пустыми. Номера выгружаются с маской.') }}</p>
      <p v-else-if="format === 'excel'">{{ t('Перед цифровыми номерами и ID добавляется табуляция для сохранения ведущих нулей и длинных значений.') }}</p>
      <p v-else>{{ t('Для импорта в Excel задайте номерам и ID тип «Текст».') }}</p>
      <p v-if="excess" class="failed" role="alert">{{ t('Слишком много отметок. Уменьшите выбор или выгрузите все результаты.') }}</p>
      <p v-if="error" class="failed" role="alert">{{ t(error) }}</p>
    </form>
    <template #footer>
      <div class="actions">
        <button class="action" @click="close">{{ busy ? t('Прервать') : t('Отмена') }}</button>
        <button class="action primary" form="cdr-export" :disabled="busy || !count || excess">
          <Download :size="14" />{{ busy ? t('Выгрузка…') : t('Скачать CSV') }}
        </button>
      </div>
    </template>
  </Dialog>
</template>

<style scoped>
form { padding: 10px }
fieldset { display: grid; gap: 6px; min-width: 0 }
label { display: grid; grid-template-columns: 80px minmax(0, 1fr); align-items: center; font-size: 12px }
p { font-size: 12px; color: var(--ui-muted); margin-top: 7px; overflow-wrap: anywhere }
.actions { display: flex; justify-content: flex-end; width: 100%; gap: 6px; border-top: 1px solid var(--ui-line); padding: 7px 10px; background: var(--ui-toolbar) }
@media (max-width: 690px) {
  label { grid-template-columns: 68px minmax(0, 1fr) }
  .control { height: 34px; padding-inline: 5px }
}
</style>
