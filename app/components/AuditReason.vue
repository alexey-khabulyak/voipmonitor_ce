<script setup lang="ts">
import { nativeActivities,validNativeReason } from '#shared/nativeAudit'
const { t }=useUiLanguage()
const props=defineProps<{activity:number}>()
const emit=defineEmits<{finish:[value:string|null]}>()
const value=ref('')
const field=ref<HTMLTextAreaElement>()
const clean=computed(()=>value.value.trim())
// PrimeVue dialogs also listen on document. Consume this Escape before
// any dialog below the prompt can process it.
function cancel(event:KeyboardEvent) {
  if(event.key!=='Escape' || event.isComposing) return
  event.preventDefault()
  event.stopImmediatePropagation()
  emit('finish',null)
}
onMounted(()=>window.addEventListener('keydown',cancel,true))
onBeforeUnmount(()=>window.removeEventListener('keydown',cancel,true))
function submit() {
  if(clean.value && validNativeReason(clean.value)) emit('finish',clean.value)
}
</script>

<template>
  <Dialog :visible="true" :close-on-escape="false" modal class="compact-ui vm-dialog" :header="t('Аудит')"
          :style="{width:'390px',maxWidth:'calc(100vw - 20px)'}" :pt="{mask:{class:'vm-mask'}}"
          :close-button-props="{'aria-label':t('Закрыть'),severity:'secondary',text:true}"
          @show="field?.focus()" @update:visible="!$event && emit('finish',null)">
    <form class="audit-form" @submit.prevent="submit">
      <b>{{ t(nativeActivities[props.activity]!) }}</b>
      <label for="audit-reason">{{ t('Причина действия') }}</label>
      <textarea id="audit-reason" ref="field" v-model="value" class="control" required rows="4" maxlength="512"
                autofocus @keydown.ctrl.enter.prevent="submit" />
      <p v-if="!validNativeReason(clean)" class="failed" role="alert">{{ t('В причине есть символы, которые журнал не поддерживает.') }}</p>
      <div>
        <button type="button" class="action" @click="emit('finish',null)">{{ t('Отмена') }}</button>
        <button class="action primary" :disabled="!clean || !validNativeReason(clean)">{{ t('Продолжить') }} · Ctrl+Enter</button>
      </div>
    </form>
  </Dialog>
</template>

<style scoped>
.audit-form { display:grid; gap:7px; padding:10px; font-size:12px }
.audit-form textarea { width:100%; height:86px; min-height:60px; max-height:40vh; resize:vertical }
.audit-form div { display:flex; gap:6px; justify-content:flex-end; flex-wrap:wrap }
</style>
