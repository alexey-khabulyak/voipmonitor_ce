<script setup lang="ts">
import { canReadMessageFile } from '#shared/access'
const { can, identity } = useAccess()
const masked = !!identity.value?.numberMask
import { Download, FileText } from '@lucide/vue'
import type { MessageRow } from '#shared/messages'
import type { SipMessage } from '#shared/sipFlow'

const props=defineProps<{row:MessageRow,sensor:string}>()
const emit=defineEmits<{close:[]}>()
const { t }=useUiLanguage()
const { formatTime, formatSensorTime,zoneLabel } = useTimeZone()
const key={id:props.row.id,time:props.row.time,method:props.row.method}
type Packet=Pick<SipMessage,'headers'|'body'|'time'|'from'|'to'|'transport'>
const packets=shallowRef<Packet[]>([])
const loading=ref('')
const error=ref('')
const controller=new AbortController()
onBeforeUnmount(()=>controller.abort())
async function read(format:'headers'|'pcap') {
  loading.value=format
  error.value=''
  const opts={query:{...key,format},retry:0,signal:controller.signal}
  try {
    if (format==='headers') {
      const result=await $fetch<{packets:Packet[]}>('/api/messages/file',opts)
      packets.value=result.packets
    } else {
      const file=await $fetch<Blob>('/api/messages/file',{...opts,responseType:'blob'})
      if (controller.signal.aborted) return
      const link=document.createElement('a')
      link.href=URL.createObjectURL(file)
      link.download='sip-'+key.method+'-'+key.id+'.pcap'
      link.click()
      setTimeout(()=>URL.revokeObjectURL(link.href),30000)
    }
  } catch(e) {
    const code=(e as {statusCode?:number}).statusCode
    error.value=code===410||code===404?'Файл SIP не найден на сенсоре.':
      code===422?'Не удалось подтвердить соответствие PCAP этой записи.':
      code===413?'SIP-захват превышает 8 МБ.':'Не удалось получить PCAP с сенсора.'
  } finally { loading.value='' }
}
</script>

<template>
  <Dialog visible modal class="compact-ui vm-dialog message-dialog" :style="{width:'780px'}" :draggable="false"
          :pt="{mask:{class:'vm-mask'}}" :header="row.method+' #'+row.id"
          :close-button-props="{'aria-label':t('Закрыть'),severity:'secondary',text:true}" @update:visible="emit('close')">
    <div class="summary">
      <time>{{ formatSensorTime(row.time,true) }} {{ zoneLabel }}</time>
      <b :class="sipClass(row.code)">{{ row.code||t('Без ответа') }}</b>
      <span>{{ t('Отклик, мс') }} · {{ row.latency??'—' }}</span>
      <span>{{ sensor }}</span>
    </div>
    <div class="peers">
      <b>{{ t('Сторона A') }}</b><b>{{ t('Сторона B') }}</b>
      <span>{{ row.caller||'—' }}{{ row.callerDomain?'@'+row.callerDomain:'' }}</span>
      <span>{{ row.called||'—' }}{{ row.calledDomain?'@'+row.calledDomain:'' }}</span>
      <HostAddress :address="row.source" :port="row.sport" :show-port="!!row.sport" />
      <HostAddress :address="row.destination" :port="row.dport" :show-port="!!row.dport" />
    </div>
    <dl>
      <template v-if="!masked">
        <dt>{{ row.method==='MESSAGE'?t('Имя файла на сенсоре'):'Call-ID' }}</dt><dd>{{ row.reference||'—' }}</dd>
      </template>
      <template v-if="row.method!=='MESSAGE'">
        <dt>CSeq</dt><dd>{{ row.cseq??'—' }}</dd>
        <dt>{{ t('Повторные запросы') }}</dt><dd>{{ row.repeats??'—' }}</dd>
      </template>
      <dt>{{ t('Размер тела, байт') }}</dt><dd>{{ row.bytes??'—' }}</dd>
    </dl>
    <p v-if="masked">{{ t('При маскировании номеров заголовки SIP и PCAP недоступны.') }}</p>
    <p v-else-if="row.capture && (!identity || !canReadMessageFile(identity,row.method))">{{ t('Нет доступа к пакетам SIP и файлу PCAP.') }}</p>
    <template v-else-if="row.capture">
      <div class="actions">
        <button class="action" :disabled="!!loading" @click="read('headers')"><FileText :size="14"/>{{ t('Пакеты SIP') }}</button>
        <button v-if="can('pcap')" class="action" :disabled="!!loading" @click="read('pcap')"><Download :size="14"/>{{ t('Скачать PCAP') }}</button>
        <span v-if="loading" role="status">{{ t('Загрузка…') }}</span>
      </div>
      <p class="warning">{{ t('Пакеты SIP и PCAP могут содержать данные авторизации и текст сообщений.') }}</p>
    </template>
    <p v-else>{{ t('Для этой записи PCAP недоступен.') }}</p>
    <p v-if="error" class="failed" role="alert">{{ t(error) }}</p>
    <details v-for="(packet,i) in packets" :key="i" :open="i===0">
      <summary>{{ formatTime(packet.time/1000) }}.{{ String(packet.time%1000000).padStart(6,'0') }} · {{ packet.transport }} ·
        {{ packet.from }} → {{ packet.to }} · {{ packet.headers.split('\n')[0] }}</summary>
      <pre>{{ packet.headers }}<template v-if="packet.body">{{ '\n\n'+packet.body }}</template></pre>
    </details>
  </Dialog>
</template>

<style scoped>
.summary,.actions { display:flex; flex-wrap:wrap; gap:5px 15px; align-items:center; overflow-wrap:anywhere }
.summary,.actions,p,dl,summary,pre { padding:6px 10px; border-bottom:1px solid var(--ui-line) }
.summary,.actions { background:var(--ui-toolbar) }
.peers,dl { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); overflow-wrap:anywhere }
.peers>* { padding:4px 10px; border-bottom:1px solid var(--ui-line); border-right:1px solid var(--ui-line) }
.peers b,summary { background:var(--ui-heading); color:var(--ui-label) }
dl { grid-template-columns:32% 1fr; gap:4px 8px }
dt { color:var(--ui-muted) }
.warning { color:#864400; background:#fff8e6 }
summary { cursor:pointer; overflow-wrap:anywhere }
pre { white-space:pre-wrap; overflow-wrap:anywhere; font:12px/1.45 Consolas,monospace }
@media(max-width:500px){ .actions { gap:4px } }
</style>
