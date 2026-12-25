<script setup lang="ts">
import { encode } from 'uqr'
import { RefreshCw } from '@lucide/vue'
const props=defineProps<{login:string,disabled?:boolean}>()
const key=defineModel<string>({required:true})
const { t }=useUiLanguage()
const code=computed(()=>{
  const { data,size }=encode(otpUri(props.login,key.value),{ecc:'M',border:2})
  let path=''
  for(let y=0;y<size;y++) for(let x=0;x<size;x++) if(data[y]![x]) path+=`M${x} ${y}h1v1h-1z`
  return { path,size }
})
</script>

<template>
  <div class="otp-key">
    <svg :viewBox="`0 0 ${code.size} ${code.size}`" role="img" :aria-label="t('QR-код ключа 2FA')" shape-rendering="crispEdges">
      <rect :width="code.size" :height="code.size" fill="#fff" /><path :d="code.path" fill="#000" />
    </svg>
    <div>
      <span>{{ t('Ключ 2FA') }}</span>
      <output>{{ key.match(/.{4}/g)?.join(' ') }}</output>
      <button type="button" class="action" :disabled="props.disabled" @click="key=newOtpKey()"><RefreshCw :size="13" />{{ t('Другой ключ') }}</button>
    </div>
  </div>
</template>

<style scoped>
.otp-key { display:flex; flex-wrap:wrap; gap:10px; align-items:center }
.otp-key > svg { width:148px; height:148px; flex:none; border:1px solid var(--ui-line) }
.otp-key div { display:grid; gap:5px; justify-items:start; min-width:0 }
.otp-key span { color:var(--ui-label); font-size:12px }
.otp-key output { font:600 14px ui-monospace,Consolas,monospace; letter-spacing:.04em; overflow-wrap:anywhere; user-select:all }
</style>
