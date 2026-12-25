<script setup lang="ts">
import { captureLabels, type CaptureFilter, type SipMessage } from '#shared/sipFlow'

const { t } = useUiLanguage()
const source = defineModel<CaptureFilter>({ required: true })
const props = defineProps<{ rows: Pick<SipMessage,'captureSource'>[] }>()
const counts = computed(() => {
  const totals = { local: 0, hep: 0, unknown: 0 }
  for (const row of props.rows) totals[row.captureSource ?? 'unknown']++
  return totals
})
</script>

<template>
  <select v-model="source" class="control capture-source" :aria-label="t('Источник захвата')"
          :title="t('Источник определён по заголовкам кадра. ID отправителя HEP в PCAP отсутствует.')">
    <option value="all">{{ t('Все источники') }} ({{ rows.length }})</option>
    <option v-for="(label, key) in captureLabels" :key="key" :value="key" :disabled="!counts[key]">
      {{ t(label) }} ({{ counts[key] }})
    </option>
  </select>
</template>

<style scoped>
.capture-source { width: auto; max-width: 100%; min-width: 0 }
</style>
