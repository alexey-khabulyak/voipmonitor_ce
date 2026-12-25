<script setup lang="ts">
const { can,identity } = useAccess()
const reason=useAuditReason()
let request:AbortController|undefined
import { Download, Files, TriangleAlert, X } from '@lucide/vue'
import type { BatchCall } from '#shared/batchFormat'
import type { BatchInput, BatchMessage, FileIssue, FileKind } from '~/lib/callFiles'

const { t } = useUiLanguage()
const props = defineProps<{ keys: BatchCall[] }>()
const emit = defineEmits<{ close: [] }>()
const { formatSensorTime, zoneLabel } = useTimeZone()
const kind = ref<FileKind>(can('wav') ? 'audio' : 'pcap')
const issues = ref<FileIssue[]>([])
const working = ref(false)
const done = ref(0)
const included = ref(0)
const packets = ref(0)
const error = ref('')
const saved = ref(false)
let worker: Worker | undefined

function stop() {
  request?.abort()
  request=undefined
  worker?.terminate()
  worker = undefined
  working.value = false
}
onBeforeUnmount(stop)
function close() {
  stop()
  emit('close')
}
function reset() {
  error.value = ''
  issues.value = []
  done.value = included.value = packets.value = 0
  saved.value = false
}
function failed() {
  stop()
  error.value = 'Не удалось собрать файл. Попробуйте выбрать меньше звонков.'
}
async function download() {
  if (working.value || !props.keys.length) return
  reset()
  working.value = true
  try {
    const keys = props.keys.map(({ ID, calldate }) => ({ ID, calldate }))
    const input:BatchInput = kind.value==='audio'
      ? {kind:'audio',keys:props.keys.map(({ ID, calldate, caller, called, callId }) => ({ ID, calldate, caller, called, callId }))}
      : {kind:'pcap',keys}
    if(identity.value?.nativeActions?.auditMode) {
      const controller=request=new AbortController()
      const note=await reason(5,controller.signal)
      if(controller.signal.aborted) return
      if(note===null) { stop();return }
      try {
        const {ticket}=await $fetch('/api/calls/batch-audit',{
          method:'POST',signal:controller.signal,retry:0,headers:auditHeaders(note),body:{kind:input.kind,keys},
        })
        if(controller.signal.aborted) return
        input.auditTicket=ticket
      } catch {
        if(!controller.signal.aborted) {
          stop()
          error.value='Не удалось записать действие в журнал аудита.'
        }
        return
      }
    }
    const current = new Worker(new URL('../workers/callFiles.worker.ts', import.meta.url), { type: 'module' })
    worker = current
    current.onerror = current.onmessageerror = () => { if (worker === current) failed() }
    current.onmessage = ({ data }: MessageEvent<BatchMessage>) => {
      if (worker !== current) return
      if (data.type === 'error') return failed()
      if (data.type === 'progress') {
        done.value = data.report.done
        packets.value = data.report.packets
        included.value = data.report.included
        if (data.report.issue) issues.value.push(data.report.issue)
        return
      }
      stop()
      if (!data.file?.size) {
        error.value = 'Нет доступных файлов для скачивания.'
        return
      }
      const link = document.createElement('a')
      link.href = URL.createObjectURL(data.file)
      link.download = input.kind === 'audio' ? 'cdr-audio.zip' : 'cdr-merged.pcap'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
      saved.value = true
    }
    current.postMessage(input)
  } catch { failed() }
}
</script>

<template>
  <Dialog visible modal class="compact-ui vm-dialog" aria-labelledby="files-title" :style="{ width: '450px' }"
          :pt="{ mask: { class: 'vm-mask' }, footer: { style: 'padding: 0' } }"
          :close-button-props="{ 'aria-label': t('Закрыть'), severity: 'secondary', text: true }"
          @update:visible="close">
    <template #header>
      <h2 id="files-title" class="p-dialog-title"><Files :size="15" />{{ t('Файлы звонков ·') }} {{ keys.length }}</h2>
    </template>
    <template #closeicon><X :size="16" /></template>
    <fieldset :disabled="working" @change="reset">
      <label v-if="can('wav')"><input v-model="kind" type="radio" value="audio" name="kind">{{ t('Архив WAV') }}</label>
      <label v-if="can('pcap')"><input v-model="kind" type="radio" value="pcap" name="kind">{{ t('Общий PCAP') }}</label>
    </fieldset>
    <p v-if="kind === 'audio'">{{ t('В ZIP войдёт отдельная запись для каждого доступного плеча. Имена файлов могут содержать номера абонентов и SIP Call-ID.') }}</p>
    <template v-else>
      <p>{{ t('Пакеты выбранных звонков объединятся по времени с сохранением исходных отметок.') }}</p>
      <p id="batch-warning" class="warning"><TriangleAlert :size="15" />{{ t(identity?.nativeActions?.noRtp ? 'Только SIP без RTP. В файле могут остаться номера и заголовки SIP.'
        : 'PCAP может содержать номера, SIP-заголовки и аудио разговора.') }}</p>
    </template>
    <p v-if="working" role="status">
      {{ done === keys.length ? t('Собираем файл…') : t('Обработано') + ' ' + done + ' ' + t('из') + ' ' + keys.length }}
      <progress :max="keys.length" :value="done" />
    </p>
    <p v-else-if="error" class="failed" role="alert">{{ t(error) }}</p>
    <p v-else-if="saved" class="answered" role="status">
      {{ t('В файле · CDR') }} {{ included }} {{ t('из') }} {{ keys.length }}<span v-if="packets"> {{ t('· пакетов') }} {{ packets }}</span>
    </p>
    <section v-if="issues.length" :aria-label="t('Проблемы с файлами')">
      <h3>{{ t('Замечания по CDR ·') }} {{ issues.length }} · {{ zoneLabel }}</h3>
      <ul tabindex="0">
        <li v-for="item in issues" :key="item.key.ID + item.key.calldate">
          <div>{{ t('CDR №') }}{{ item.key.ID }}<small>{{ formatSensorTime(item.key.calldate, true) }}</small></div>
          <span :class="item.partial ? 'redirect' : 'failed'">{{ t(item.reason) }}</span>
        </li>
      </ul>
    </section>
    <template #footer>
      <div class="actions">
        <button class="action" @click="close">{{ working ? t('Прервать') : t('Закрыть окно') }}</button>
        <button class="action primary" :disabled="working || !keys.length" :aria-describedby="kind === 'pcap' ? 'batch-warning' : undefined"
                @click="download">
          <Download :size="14" />{{ t(kind === 'audio' ? 'Скачать ZIP' : 'Скачать PCAP') }}
        </button>
      </div>
    </template>
  </Dialog>
</template>

<style scoped>
h2, fieldset, label, .actions, .warning { display: flex; gap: 6px; align-items: center }
fieldset { padding: 8px 10px 0; gap: 16px; flex-wrap: wrap }
.actions { flex-wrap: wrap }
label { font-size: 12px; cursor: pointer }
input, progress { accent-color: #215cd9 }
p { padding: 7px 10px; font-size: 12px; color: var(--ui-muted) }
.warning { color: #854d0e; background: #fff7e2 }
.warning svg { flex: none }
progress { display: block; width: 100%; height: 7px; margin-top: 5px }
section { font-size: 12px; overflow-wrap: anywhere }
h3 { padding: 4px 10px; font-weight: 600; background: var(--ui-heading); border-block: 1px solid var(--ui-line) }
ul { max-height: 180px; overflow: auto }
li { display: grid; grid-template-columns: 44% 1fr; gap: 6px; padding: 4px 10px; border-bottom: 1px solid var(--ui-line) }
small { display: block; font-size: 11px; color: var(--ui-muted) }
.actions { width: 100%; justify-content: flex-end; background: var(--ui-toolbar); border-top: 1px solid var(--ui-line); padding: 7px 10px }
@media (max-width: 690px) { label { min-height: 30px } }
</style>
