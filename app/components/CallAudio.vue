<script setup lang="ts">
const { can,identity } = useAccess()
const reason=useAuditReason()
import { Download, Play } from '@lucide/vue'

const { t } = useUiLanguage()
const props = defineProps<{ id: string, date: string }>()
const wav = shallowRef<Blob>()
const showPlayer = ref(false)
const order = ref('')
const audioUrl = ref('')
const pending = ref(false)
const message = ref('')
const controller = new AbortController()
const errors: Record<number, string> = {
  404: 'Файлы записи на сенсоре не найдены.',
  415: 'Для этой записи нет поддерживаемого аудиопотока.',
  422: 'Файл записи неполный или повреждён.',
  502: 'Нет связи со службой аудио на сенсоре.'
}

// Listening and downloading are separate rights and separate audit events.
// The server learns of each only from its own request, so a copy fetched for
// one action is never reused for the other.
let downloadUrl = ''

async function fetchAudio(download: boolean) {
  const params = new URLSearchParams({ date: props.date })
  if (download) params.set('download', '1')
  const note=await reason(download?1:3,controller.signal)
  if(note===null) return
  const response = await fetch('/api/calls/' + props.id + '/audio?' + params, {
    signal: controller.signal, redirect:'error',headers:auditHeaders(note),
  })
  if(response.headers.has('x-audit-failed')) {
    message.value='Не удалось записать действие в журнал аудита.'
    return
  }
  if (!response.ok) {
    message.value = errors[response.status] || 'Не удалось получить запись. Попробуйте ещё раз.'
    return
  }
  const blob = await response.blob()
  const header = new DataView(await blob.slice(0, 12).arrayBuffer())
  if (blob.size < 44 || header.getUint32(0) !== 0x52494646 || header.getUint32(8) !== 0x57415645 ||
      header.getUint32(4, true) + 8 > blob.size) {
    message.value = errors[422]!
    return
  }
  if (controller.signal.aborted) return
  return { blob, order: response.headers.get('X-CDR-Channel-Order') || '' }
}

async function useAudio(download: boolean) {
  if (pending.value) return
  message.value = ''
  pending.value = true
  try {
    if(download && downloadUrl && identity.value?.nativeActions?.auditMode) {
      URL.revokeObjectURL(downloadUrl)
      downloadUrl=''
    }
    if (!(download ? downloadUrl : audioUrl.value)) {
      const file = await fetchAudio(download)
      if (!file) return
      if (download) downloadUrl = URL.createObjectURL(file.blob)
      else {
        wav.value = file.blob
        order.value = file.order
        audioUrl.value = URL.createObjectURL(file.blob)
      }
    }
    if (download) {
      const link = document.createElement('a')
      link.href = downloadUrl
      link.download = 'call-' + props.id + '.wav'
      link.click()
    } else {
      showPlayer.value = true
    }
  } catch {
    if (!controller.signal.aborted) message.value = 'Не удалось открыть запись. Попробуйте ещё раз.'
  } finally {
    pending.value = false
  }
}

onBeforeUnmount(() => {
  controller.abort()
  if (audioUrl.value) URL.revokeObjectURL(audioUrl.value)
  if (downloadUrl) URL.revokeObjectURL(downloadUrl)
})
</script>

<template>
  <button v-if="!showPlayer && can('play')" class="action primary" :disabled="pending" @click="useAudio(false)">
    <Play :size="13" /> {{ t('Слушать') }}
  </button>
  <button v-if="can('wav')" class="action" :disabled="pending" @click="useAudio(true)">
    <Download :size="14" /> {{ t('Скачать WAV') }}
  </button>
  <CallPlayer v-if="showPlayer && wav" :wav="wav" :order="order" :src="audioUrl" />
  <p v-if="pending" role="status">{{ t('Получаем запись…') }}</p>
  <p v-if="message" role="alert">{{ t(message) }}</p>
</template>
