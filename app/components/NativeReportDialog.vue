<script setup lang="ts">
import { X } from '@lucide/vue'

defineProps<{ title:string, confirm?:string, report:{id:number,name:string|null}, saving:boolean, dirty?:boolean, warning:string }>()
const emit = defineEmits<{ close:[], save:[] }>()
const { t } = useUiLanguage()
const dialog = ref<HTMLDialogElement>()
onMounted(() => dialog.value?.showModal())
</script>

<template>
  <dialog ref="dialog" class="report-access" aria-labelledby="access-heading" @cancel.prevent="!saving && emit('close')">
    <form @submit.prevent="emit('save')">
      <header>
        <strong id="access-heading">{{ t(title) }} · {{ report.name || report.id }}</strong>
        <button type="button" class="action" :disabled="saving" :aria-label="t('Закрыть')" @click="emit('close')"><X :size="15" /></button>
      </header>
      <slot />
      <p v-if="warning" role="alert">{{ t(warning) }}</p>
      <footer>
        <button class="action primary" :disabled="saving || !dirty">{{ t(confirm || 'Сохранить') }}</button>
        <button class="action" type="button" :disabled="saving" @click="emit('close')">{{ t('Отмена') }}</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.report-access { padding: 0; width: min(460px, 96vw); max-width: 96vw; max-height: 92dvh; border: 1px solid var(--ui-line); color: inherit; border-radius: 5px; box-shadow: 0 10px 40px #10274933; margin: auto }
.report-access::backdrop { background: #15294340 }
form { display: flex; flex-direction: column; max-height: 91dvh; font-size: 12px }
header, footer { flex: none; display: flex; align-items: center; gap: 6px; padding: 6px 9px; background: var(--ui-toolbar) }
header { justify-content: space-between; border-bottom: 1px solid var(--ui-line) }
strong { overflow: hidden; white-space: nowrap; text-overflow: ellipsis }
footer { justify-content: flex-end; border-top: 1px solid var(--ui-line) }
p { color: var(--ui-muted); margin: 9px }
[role=alert] { color: #b82f43 }
</style>
