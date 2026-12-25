<script setup lang="ts">
import { Share2 } from '@lucide/vue'
import { callFragment,type CallKey } from '#shared/cdrLinks'
const props=defineProps<{call:CallKey}>()
const { t }=useUiLanguage()
const {identity,can}=useAccess()
const visible=defineModel<boolean>('visible',{required:true})
const busy=ref(false), failed=ref(false)
const options=reactive({ validDays:1,anonIps:true,rtp:false })
const local=computed(()=>location.origin+'/calls'+callFragment(props.call))
const created=ref<{url:string,password:string,id:string}|null>(null)
async function run() {
  if (busy.value) return
  busy.value=true
  failed.value=false
  created.value=null
  const {ID,calldate}=props.call
  try {
    const data=await $fetch('/api/shares',{method:'POST',body:{action:'create',key:{ID,calldate},...options}})
    if (data.created) created.value={id:data.created.id,url:location.origin+'/share#'+data.created.token,password:data.created.password}
  } catch { failed.value=true }
  finally { busy.value=false }
}
</script>

<template>
  <button class="action" @click="visible=true"><Share2 :size="14" />{{ t('Поделиться') }}</button>
  <Dialog v-model:visible="visible" modal class="compact-ui vm-dialog" :pt="{ mask:{class:'vm-mask'} }"
    :style="{width:'520px',maxWidth:'96vw'}" :header="t('Обмен CDR по ссылке')+' #'+call.ID" @hide="created=null">
    <form class="share" @submit.prevent="run()">
      <label v-if="identity?.nativeActions?.privateShare">{{ t('Ссылка со входом в WebUI') }}<input class="control" readonly :value="local" @focus="($event.target as HTMLInputElement).select()"></label>
      <template v-if="can('share')">
      <strong>{{ t('Локальная ссылка с паролем') }}</strong>
      <span v-if="identity?.nativeActions?.temporaryShares">{{ t('Ссылка перестанет работать при перезапуске WebUI.') }}</span>
      <span>{{ t('Доступна история SIP без заголовков, аудио и PCAP.') }}</span>
      <div class="opts">
        <label>{{ t('Срок в днях') }} <input v-model.number="options.validDays" class="control" type="number" min="1" max="365" required></label>
        <label><input v-model="options.anonIps" type="checkbox"> {{ t('Скрыть IP') }}</label>
        <label v-if="!identity?.nativeActions?.noRtp"><input v-model="options.rtp" type="checkbox"> RTP</label>
        <button class="action primary" :disabled="busy">{{ t('Создать ссылку') }}</button>
      </div>
      <div v-if="failed" class="failed">{{ t('Не удалось изменить ссылки') }}</div>
      <template v-if="created">
        <label>{{ t('Ссылка') }} · {{ created.id.slice(0,8) }}<input class="control" readonly :value="created.url" @focus="($event.target as HTMLInputElement).select()"></label>
        <label>{{ t('Пароль показывается один раз') }}<input class="control" readonly :value="created.password" @focus="($event.target as HTMLInputElement).select()"></label>
      </template>
      </template>
    </form>
  </Dialog>
</template>
<style scoped>
.share { padding:10px; display:grid; gap:9px; min-width:0; grid-template-columns: minmax(0,1fr) }
.share input[readonly] { display:block; width:100%; margin-top:4px; font-family:monospace }
.share input[type=number] { width:66px }
.opts { display:flex; flex-wrap:wrap; align-items:center; gap:8px }
.opts button { margin-left:auto }
</style>
