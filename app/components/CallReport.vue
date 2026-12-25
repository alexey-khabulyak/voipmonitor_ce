<script setup lang="ts">
const { can, identity } = useAccess()
const mask = identity.value?.numberMask
import { ArrowLeft, Download, Eye, FileText, Pencil } from '@lucide/vue'
import { reportHtml, reportIpNotice, reportSections, type ReportSection } from '~/lib/callReport'
import { reportPreview, reportZip } from '~/lib/reportFiles'
import type { CallRecord } from '~/utils/cdr'

const props = defineProps<{ call: CallRecord }>()
const emit = defineEmits<{ back: [] }>()
const { t, language } = useUiLanguage()
const { zone, sensorTime } = useTimeZone()
const sections = (['basic', 'sip', 'media', 'quality', 'legs'] as const).filter(k => k !== 'sip' || (!mask && can('sip')))
const attachments = (['wav', 'pcap'] as const).filter(k => !mask && can(k))
const selected = ref<ReportSection[]>(['basic', 'media'])
const comment = ref('')
useCallEditor(()=>!!comment.value)
const snapshot = shallowRef<Awaited<ReturnType<typeof reportPreview>>>()
const busy = ref(false)
const progress = ref('')
const error = ref('')
const controller = new AbortController()
const { signal } = controller
onBeforeUnmount(() => controller.abort())
const html = computed(() => snapshot.value
  ? reportHtml(snapshot.value.record, snapshot.value.sections, comment.value, snapshot.value, language.value, zone.value, mask, sensorTime) : '')
const canPreview = computed(() => (selected.value.length > 0 || !!comment.value.trim()))
const alert = computed(() => attachments.some(key => selected.value.includes(key)))
const panel = ref<HTMLElement>()
onMounted(() => panel.value?.scrollIntoView({ block: 'start' }))

async function prepare() {
  if (busy.value || !canPreview.value) return
  busy.value = true
  error.value = ''
  try {
    const data = await reportPreview(props.call, selected.value, signal, label => { progress.value = label }, mask)
    if (signal.aborted) return
    snapshot.value = data
    // Resolve the document before switching to the download step.
    if (!html.value) throw new Error('Empty report')
    panel.value?.scrollIntoView({ block: 'start' })
  } catch {
    snapshot.value = undefined
    error.value = 'Не удалось подготовить отчёт. Повторите попытку.'
  } finally { busy.value = false; progress.value = '' }
}

async function download() {
  if (!snapshot.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const zip = await reportZip(html.value, snapshot.value.files)
    if (signal.aborted) return
    const link = document.createElement('a')
    link.href = URL.createObjectURL(zip)
    link.download = 'report-cdr-' + props.call.ID + '-' + props.call.calldate.replace(/[- :]/g, '') + 'Z.zip'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  } catch { error.value = 'Не удалось создать ZIP. Попробуйте без вложений.' }
  finally { busy.value = false }
}
</script>

<template>
  <section ref="panel" class="report" :aria-label="t('Отчёт о проблеме')">
    <div class="report-bar">
      <button class="action" @click="emit('back')"><ArrowLeft :size="14" />{{ t('Обзор') }}</button>
      <strong>{{ snapshot ? t('Предпросмотр') : t('Отчёт о проблеме') }}</strong>
      <template v-if="snapshot">
        <button class="action" :disabled="busy" @click="snapshot = undefined; error = ''"><Pencil :size="13" />{{ t('Изменить') }}</button>
        <button class="action primary" :disabled="busy" @click="download"><Download :size="14" />{{ t('Скачать ZIP') }}</button>
      </template>
    </div>
    <div v-if="error" class="notice failed" role="alert">{{ t(error) }}</div>
    <template v-if="snapshot">
      <div class="files"><FileText :size="14" />report.html
        <span v-for="file in snapshot.files" :key="file.name">+ {{ file.name }}</span>
      </div>
      <div v-if="snapshot.warnings.length" class="notice warning" role="alert">
        {{ t('Часть данных недоступна. Ниже указан состав отчёта.') }}
        <button class="action" :disabled="busy" @click="prepare()">{{ t('Повторить') }}</button>
      </div>
      <iframe sandbox="" referrerpolicy="no-referrer" :title="t('Предпросмотр отчёта')" :srcdoc="html" />
    </template>
    <form v-else @submit.prevent="prepare">
      <fieldset :disabled="busy">
        <legend>{{ t('Разделы отчёта') }}</legend>
        <div class="options">
          <label v-for="key in sections" :key="key"><input v-model="selected" type="checkbox" :value="key" />{{ t(reportSections[key]) }}</label>
        </div>
        <template v-if="!mask">
          <label class="comment" for="report-comment">{{ t('Комментарий оператора') }}<span>{{ comment.length }} / 2000</span></label>
          <textarea id="report-comment" v-model="comment" class="control" maxlength="2000" rows="3" />
        </template>
      </fieldset>
      <fieldset v-if="attachments.length" :disabled="busy">
        <legend>{{ t('Вложения') }}</legend>
        <div class="attach">
          <label v-for="key in attachments" :key="key"><input v-model="selected" type="checkbox" :value="key"
                 aria-describedby="attachment-notice" />{{ reportSections[key] }}</label>
        </div>
        <p id="attachment-notice" :class="{ warning: alert }">{{ t('PCAP может содержать пароли, DTMF и аудио. WAV содержит запись разговора. Выбранные файлы загрузятся при предпросмотре.') }}</p>
      </fieldset>
      <p v-if="mask" class="notice">{{ t('Номера замаскированы. IP-адреса видны. В ZIP войдёт только HTML без комментария, обмена SIP и вложений.') }}</p>
      <p v-else class="notice">{{ t('Отчёт может содержать номера и IP-адреса. Проверьте его перед передачей. Заметки и цифры DTMF в HTML не включаются.') }}</p>
      <div class="footer">
        <span v-if="busy" role="status">{{ t('Подготовка отчёта…') }} {{ t(progress) }}</span>
        <span v-else>{{ t('Архив ZIP создаётся в браузере.') }}</span>
        <button class="action primary" :disabled="busy || !canPreview"><Eye :size="14" />{{ t('Предпросмотр') }}</button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.report { color: var(--ui-label); font-size: 12px }
.report-bar, .files, .footer, .attach, .comment, .notice { display: flex; flex-wrap: wrap; align-items: center; gap: 6px }
.report-bar, .footer, legend { padding: 6px 10px; background: var(--ui-toolbar); border-bottom: 1px solid var(--ui-line) }
.report-bar { position: sticky; top: 0; z-index: 1 }
.report-bar strong, .footer span { margin-right: auto }
legend { width: 100%; font-weight: 600; background: var(--ui-heading); padding-block: 4px }
fieldset { min-width: 0; border: 0; padding: 0 0 8px; margin: 0 }
.options { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 0 10px; padding: 4px 10px }
.attach { padding: 3px 10px; gap: 18px }
label { display: flex; gap: 6px; align-items: center; min-height: 28px; cursor: pointer }
input { accent-color: #205eb8; width: 14px; height: 14px }
.comment { margin-inline: 10px; justify-content: space-between; font-weight: 600 }
.comment span { font-weight: 400; color: var(--ui-muted) }
.report textarea.control { display: block; margin-inline: 10px; width: calc(100% - 20px); height: 72px; min-height: 52px; padding: 5px 7px; resize: vertical; white-space: pre-wrap; overflow-wrap: anywhere }
.notice, .files, #attachment-notice { padding: 5px 10px; overflow-wrap: anywhere }
.files { border-bottom: 1px solid var(--ui-line) }
.warning { color: #854500; background: #fff5df }
.footer { border-top: 1px solid var(--ui-line); color: var(--ui-muted) }
iframe { display: block; width: 100%; height: min(60dvh, 590px); border: 0; background: white }
@container call-window (max-width: 675px) {
  .options { grid-template-columns: repeat(2,minmax(0,1fr)) }
  .report label { min-height: 34px }
}
@container call-window (max-width: 475px) {
  .options { grid-template-columns: 1fr }
  .report-bar:has(.primary) strong { display: none }
  .report-bar { padding: 5px; gap: 4px }
  .report-bar .action { padding-inline: 5px; font-size: 11px }
  .report-bar .action.primary { margin-left: auto }
  .footer { position: sticky; bottom: 0 }
  .footer span { font-size: 11px }
  .footer .action { width: 100% }
}
</style>
