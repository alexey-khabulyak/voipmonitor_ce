<script setup lang="ts">
import { codecName } from '#shared/cdr'
const { t }=useUiLanguage()
const { formatTime, formatSensorTime,zoneLabel } = useTimeZone()
useHead(()=>({title:t('Обмен CDR по ссылке')+' · VoIPmonitor'}))
const password=ref(''), busy=ref(false), failed=ref(false)
const route=useRoute()
const request=(token:string)=> $fetch('/api/shared-call',{method:'POST',body:{token,password:password.value},retry:0})
const result=shallowRef<Awaited<ReturnType<typeof request>>>()
watch(()=>route.hash,()=>{ result.value=undefined;password.value='';failed.value=false })
async function open() {
  const token=route.hash.slice(1)
  busy.value=true
  failed.value=false
  try {
    const data=await request(token)
    if (token===route.hash.slice(1)) result.value=data
  } catch { failed.value=true }
  finally { password.value='';busy.value=false }
}
</script>
<template>
  <main class="compact-ui shared">
    <div class="vm-bar"><strong>VoIPmonitor · {{ t('Обмен CDR по ссылке') }}</strong> <LanguageSelect /></div>
    <form v-if="!result" @submit.prevent="open">
      <label>{{ t('Пароль') }} <input v-model="password" class="control" type="password" required autocomplete="off"></label>
      <button class="action primary" :disabled="busy">{{ t('Открыть') }}</button>
      <p v-if="failed" class="failed">{{ t('Проверьте пароль и срок действия ссылки.') }}</p>
    </form>
    <section v-else class="vm-scroll">
      <h3>{{ formatSensorTime(result.date,true) }} · {{ zoneLabel }}</h3>
      <p v-if="result.incomplete" class="failed">{{ t('История SIP неполная') }}</p>
      <table v-if="result.streams.length"><thead><tr><th>RTP</th><th>{{ t('Кодек') }}</th><th>{{ t('Принято') }}</th><th>{{ t('Потери') }}</th></tr></thead>
        <tbody><tr v-for="(r,i) in result.streams" :key="i"><td>{{ Number(r.direction)===4?'A → B':Number(r.direction)===8?'B → A':'—' }}</td><td>{{ codecName(r.payload) }}</td><td>{{ r.received }}</td><td>{{ r.loss ?? '—' }}</td></tr></tbody>
      </table>
      <table><thead><tr><th>{{ t('Время') }}</th><th>{{ t('Источник') }}</th><th>{{ t('Назначение') }}</th><th>SIP</th></tr></thead>
        <tbody><tr v-for="(m,i) in result.messages" :key="i"><td>{{ formatTime(m.time/1000) }}</td><td>{{ m.from }}</td><td>{{ m.to }}</td><td>{{ m.code }} {{ m.method }}</td></tr></tbody>
      </table>
    </section>
  </main>
</template>
<style scoped>
.shared { max-width:900px; margin:auto; height:100dvh; display:flex; flex-direction:column; background:var(--ui-toolbar) }
.shared .vm-bar { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; padding:8px; border-bottom:1px solid var(--ui-line) }
.shared form,.shared section { padding:12px; overflow:auto }
.shared button { margin:6px }
.shared table { width:100%; border-collapse:collapse; margin-bottom:12px; background:white }
.shared :is(th,td) { text-align:left; padding:4px 8px; border:1px solid var(--ui-line); white-space:nowrap }
.shared th { background:var(--ui-heading) }
</style>
