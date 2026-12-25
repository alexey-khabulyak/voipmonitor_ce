<script setup lang="ts">
import { Download, LoaderCircle } from '@lucide/vue'

const { t } = useUiLanguage()
const { identity } = useAccess()
const props = defineProps<{ url: string, filename: string, registration?: boolean, ipRevision?:number }>()
const emit = defineEmits<{ reload:[] }>()
const reason=useAuditReason()
const conflict = ref(false)
const pending = ref(false)
const message = ref('')
const partial = ref('')
const controller = new AbortController()
onBeforeUnmount(() => controller.abort())

async function download() {
  if (pending.value || conflict.value) return
  pending.value = true
  message.value = partial.value = ''
  try {
    const note=props.registration ? '' : await reason(2,controller.signal)
    if(note===null) return
    const response = await fetch(props.url, {
      signal: controller.signal, redirect:'error',headers:auditHeaders(note),
    })
    if(response.headers.has('x-audit-failed')) {
      message.value='Не удалось записать действие в журнал аудита.'
      return
    }
    if (props.ipRevision && response.status === 409) {
      conflict.value = true
      message.value = 'Правила замены IP изменились. Обновите список перед скачиванием.'
      return
    }
    if (response.status === 404) {
      message.value = props.registration ? 'Запись изменилась или недоступна. Закройте карточку и обновите список.' : 'На сенсоре нет пакетов для этого звонка.'
      return
    }
    if (response.status === 410) {
      message.value = 'Файл ещё не записан или уже удалён с сенсора.'
      return
    }
    if (response.status === 415 || response.status === 422) {
      message.value = props.ipRevision ? 'Не удалось заменить IP во всех пакетах. Файл не выдан.' : 'Сенсор не смог прочитать файл захвата.'
      return
    }
    if (response.status === 502 || response.status === 503) {
      message.value = 'Не удалось получить PCAP с сенсора. Попробуйте позже.'
      return
    }
    if (response.status === 413) {
      message.value = 'Файл PCAP слишком большой.'
      return
    }
    if (!response.ok) throw new Error('Export failed')
    if (props.ipRevision && response.headers.get('x-cdr-ip-revision') !== String(props.ipRevision)) {
      await response.body?.cancel()
      throw new Error('Unconfirmed IP replacement')
    }
    const file = await response.blob()
    const header = new DataView(await file.slice(0, 4).arrayBuffer())
    if (file.size < 40 || header.getUint32(0, true) !== 0xa1b2c3d4) throw new Error('Invalid PCAP')
    if (controller.signal.aborted) return
    const link = document.createElement('a')
    link.href = URL.createObjectURL(file)
    link.download = props.filename
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    // The sensor keeps SIP and RTP separately. One of them can be missing or already cleaned.
    const missing = response.headers.get('x-cdr-missing')
    if (missing === 'SIP') partial.value = 'Нет файла SIP, остальные пакеты включены'
    if (missing === 'RTP') partial.value = 'Нет файла RTP, остальные пакеты включены'
  } catch {
    if (!controller.signal.aborted) message.value = 'Не удалось скачать PCAP. Попробуйте ещё раз.'
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <button class="action" :disabled="pending || conflict" aria-describedby="pcap-note" @click="download">
    <LoaderCircle v-if="pending" class="animate-spin" :size="14" /><Download v-else :size="14" />
    {{ t(ipRevision ? 'PCAP с заменой IP' : 'Скачать PCAP') }}
  </button>
  <p v-if="pending" role="status">{{ t('Получаем пакеты…') }}</p>
  <p v-if="message" role="alert">{{ t(message) }} <button v-if="conflict" class="action" @click="emit('reload')">{{ t('Обновить') }}</button></p>
  <p v-if="partial" class="redirect" role="status">{{ t(partial) }}</p>
  <p v-if="ipRevision" id="pcap-note">{{ t('IPv4 по правилам справочника, остальные адреса заменяются на 0.0.0.0. Звук удаляется. Номера, Call-ID и текст SIP могут остаться.') }}</p>
  <p v-else-if="!registration && identity?.nativeActions?.noRtp" id="pcap-note">{{ t('Только SIP без RTP. В файле могут остаться номера и заголовки SIP.') }}</p>
  <p v-else id="pcap-note">{{ t(registration ? 'PCAP может содержать данные аутентификации SIP Digest.' : 'PCAP для Wireshark может содержать аудио разговора.') }}</p>
</template>
