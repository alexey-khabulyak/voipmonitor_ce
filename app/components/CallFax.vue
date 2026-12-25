<script setup lang="ts">
import { FileDown, LoaderCircle } from '@lucide/vue'

const { t } = useUiLanguage()
const props = defineProps<{ id: string, date: string }>()
const reason=useAuditReason()
const pending = ref(false)
const message = ref('')
const controller = new AbortController()
onBeforeUnmount(() => controller.abort())
const errors: Record<number, string> = {
  403: 'Нет права на скачивание факса.',
  404: 'Страницы факса или файлы захвата не найдены.',
  413: 'Превышен допустимый размер факса.',
  415: 'Формат факса не поддерживается. Нужен T.38 без ECM.',
  422: 'Данные факса повреждены или неполны.',
}

async function download() {
  if (pending.value) return
  pending.value = true
  message.value = ''
  try {
    const note=await reason(4,controller.signal)
    if(note===null) return
    const query = new URLSearchParams({ date: props.date })
    const response = await fetch('/api/calls/' + props.id + '/fax?' + query, {
      signal: controller.signal, redirect: 'error',headers:auditHeaders(note),
    })
    if(response.headers.has('x-audit-failed')) {
      message.value='Не удалось записать действие в журнал аудита.'
      return
    }
    if (!response.ok) {
      message.value = errors[response.status] || 'Не удалось скачать факс. Попробуйте ещё раз.'
      return
    }
    const file = await response.blob()
    if (file.type !== 'application/pdf' || await file.slice(0, 5).text() !== '%PDF-' ||
        !(await file.slice(-16).text()).trimEnd().endsWith('%%EOF')) throw new Error('Invalid PDF')
    if (controller.signal.aborted) return
    const link = document.createElement('a')
    link.href = URL.createObjectURL(file)
    link.download = 'call-' + props.id + '.pdf'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  } catch {
    if (!controller.signal.aborted) message.value = 'Не удалось скачать факс. Попробуйте ещё раз.'
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <button type="button" class="action" :disabled="pending" :aria-busy="pending" @click="download">
    <LoaderCircle v-if="pending" class="animate-spin" :size="14" /><FileDown v-else :size="14" />
    {{ t(pending ? 'Подготовка PDF…' : 'Скачать факс (PDF)') }}
  </button>
  <p v-if="message" role="alert">{{ t(message) }}</p>
</template>
