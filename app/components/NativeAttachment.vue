<script setup lang="ts">
import { attachmentInput,attachmentLimit } from '#shared/nativeAttachment'
import { Paperclip,X } from '@lucide/vue'

defineProps<{disabled:boolean}>()
const { t }=useUiLanguage()
const input=ref<HTMLInputElement>()
const name=ref('')
const invalid=ref(false)
const message='Выберите непустой файл до 700 КиБ с простым именем.'
async function read() {
  const file=input.value?.files?.[0]
  if(!file) return
  try {
    if(file.size>attachmentLimit || !file.size) throw Error()
    const data=await new Promise<string>((resolve,reject)=>{
      const reader=new FileReader()
      reader.onload=()=>resolve(String(reader.result).split(',')[1] || '')
      reader.onerror=reader.onabort=()=>reject(Error())
      reader.readAsDataURL(file)
    })
    return attachmentInput.parse({name:file.name,data})
  } catch {
    invalid.value=true
    throw Error('Invalid attachment')
  }
}
function clear() {
  if(input.value) input.value.value=''
  name.value=''
  invalid.value=false
}
defineExpose({read,clear})
</script>
<template>
  <div class="upload">
    <input ref="input" type="file" hidden :disabled="disabled" @change="name=input?.files?.[0]?.name||''; invalid=false">
    <button class="action" type="button" :disabled="disabled" :title="t('Выбрать файл')" @click="input?.click()">
      <Paperclip :size="13"/>{{ t('Вложение до 700 КиБ') }}
    </button>
    <bdi v-if="name" :title="name">{{ name }}</bdi>
    <button v-if="name" class="action" type="button" :disabled="disabled" :aria-label="t('Очистить')" @click="clear"><X :size="13"/></button>
    <span v-if="invalid" role="alert" class="failed">{{ t(message) }}</span>
  </div>
</template>
<style scoped>
.upload { display:flex; align-items:center; flex-wrap:wrap; gap:4px; min-width:0; max-width:100%; font-size:12px }
.upload bdi { min-width:0; max-width:170px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
</style>
