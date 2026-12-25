<script setup lang="ts">
import { Check, Link2 } from '@lucide/vue'

const { t } = useUiLanguage()
const props = defineProps<{ hash: string, label: string, sensitive?: boolean }>()
const copied = ref(false)
let timeout: number | undefined
onBeforeUnmount(() => window.clearTimeout(timeout))
watch(() => props.hash, () => { copied.value = false })

async function copy() {
  const url = window.location.origin + '/calls' + props.hash
  try {
    await navigator.clipboard.writeText(url)
    copied.value = true
    window.clearTimeout(timeout)
    timeout = window.setTimeout(() => { copied.value = false }, 2500)
  } catch {
    window.prompt(props.sensitive ? t('Скопируйте ссылку без последовательности DTMF') : t('Скопируйте ссылку'), url)
  }
}
</script>

<template>
  <button type="button" class="action copy-link" :aria-label="label"
          :title="sensitive ? label + ' ' + t('без последовательности DTMF') : label" @click="copy">
    <Check v-if="copied" :size="15" class="answered" /><Link2 v-else :size="15" />
    <span v-if="copied" role="status">{{ sensitive ? t('Скопировано без DTMF') : t('Ссылка скопирована') }}</span>
  </button>
</template>

<style scoped>
.compact-ui .copy-link { position: relative; width: 28px; padding: 0; flex: none; color: var(--ui-label) }
.copy-link span { position: absolute; z-index: 3; top: calc(100% + 4px); right: 0; padding: 4px 8px; background: #243752; color: white; border-radius: 4px; pointer-events: none }
@media (max-width: 690px) { .compact-ui .copy-link { width: 33px } }
</style>
