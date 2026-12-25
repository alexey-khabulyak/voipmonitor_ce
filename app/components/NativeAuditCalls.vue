<script setup lang="ts">
import { ChevronLeft, ChevronRight } from '@lucide/vue'
import { callFragment } from '#shared/cdrLinks'
import type { NativeAuditCalls, NativeAuditCriterion } from '#shared/nativeAudit'

const labels:Record<NativeAuditCriterion['field'],string> = {
  from:'Начало поиска', to:'Конец поиска', caller:searchLabels.caller, called:searchLabels.called, number:'Номер A или B',
  sourceIp:searchLabels.sourceIp, destinationIp:searchLabels.destinationIp, ip:'SIP IP A или B',
  sourcePort:searchLabels.sourcePort, destinationPort:searchLabels.destinationPort, port:'Порт A или B',
  sipCode:searchLabels.sipCode,
  callerDomain:'Домен A', calledDomain:'Домен B', domain:'Домен A или B',
  duration:'Длительность, с', connectDuration:'Разговор, с', pdd:'PDD, с', ringing:'Дозвон, с',
  sensor:'Сенсор', hangup:'Кто завершил',
}
const comparisons = { exact:'=', prefix:'начинается с', suffix:'заканчивается на', contains:'содержит', atLeast:'≥', below:'<' }
const props = defineProps<{ id:number }>()
const { t } = useUiLanguage()
const { formatTime, formatSensorTime, zoneLabel, zone } = useTimeZone()
const data = shallowRef<NativeAuditCalls>()
const page = ref(1)
const busy = ref(true)
const failed = ref(false)
const controller = new AbortController()

async function load(next:number) {
  busy.value = true
  failed.value = false
  data.value = undefined
  page.value = next
  try {
    data.value = await $fetch('/api/native-audit-calls', {
      query: { id:props.id, page:next, zone:zone.value }, signal:controller.signal, retry:0,
    })
  } catch { failed.value = true }
  finally { busy.value = false }
}
onMounted(() => load(1))
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <section class="linked-calls" :aria-busy="busy">
    <div v-if="data?.criteria" class="criteria">
      <strong>{{ t('Условия поиска') }}</strong>
      <span v-for="item in data.criteria" :key="item.field">
        {{ t(labels[item.field]) }}
        <template v-if="item.field === 'from' || item.field === 'to'">
          {{ item.field === 'from' ? '≥' : '≤' }} <b>{{ formatTime(item.value,true) }}</b>
        </template>
        <template v-else>{{ item.match === 'exact' ? '=' : t(comparisons[item.match]) }} <b>{{ item.value }}</b></template>
      </span>
    </div>
    <header>
      <strong>{{ t('Связанные звонки') }}</strong>
      <span>{{ zoneLabel }}</span>
      <small v-if="data?.criteria">{{ t('Повторный поиск с текущими правами автора') }}</small>
      <div v-if="page > 1 || data?.more" class="pager">
        <button class="action" :disabled="busy || page <= 1" :aria-label="t('Предыдущая страница')" @click="load(page-1)"><ChevronLeft :size="14" /></button>
        {{ page }}
        <button class="action" :disabled="busy || !data?.more" :aria-label="t('Следующая страница')" @click="load(page+1)"><ChevronRight :size="14" /></button>
      </div>
    </header>
    <p v-if="busy">{{ t('Загрузка…') }}</p>
    <p v-else-if="failed" role="alert" class="failed">{{ t('Не удалось загрузить связанные звонки.') }}
      <button class="action" @click="load(page)">{{ t('Повторить') }}</button>
    </p>
    <p v-else-if="data?.unavailable === 'author'">{{ t('Не удалось подтвердить доступ автора к CDR. Поиск не выполнен.') }}</p>
    <p v-else-if="data?.unavailable === 'filter'">{{ t('Не удалось восстановить все условия фильтра. Поиск не выполнен.') }}</p>
    <p v-else-if="!data?.rows.length">{{ t('Связанные звонки не найдены.') }}</p>
    <template v-else>
      <div class="line heading"><span>CDR</span><span>{{ t('Время') }}</span><span>{{ t('Откуда · A') }}</span><span>{{ t('Куда · B') }}</span></div>
      <NuxtLink v-for="call in data.rows" :key="callFragment(call)" class="line" :to="'/calls' + callFragment(call)">
        <strong>#{{ call.ID }}</strong><time>{{ formatSensorTime(call.calldate,true) }}</time>
        <span>A · {{ call.caller || '—' }}</span><span>B · {{ call.called || '—' }}</span>
      </NuxtLink>
    </template>
  </section>
</template>

<style scoped>
.linked-calls { border-left:3px solid #729cd8; padding:0 6px 6px; background:var(--ui-toolbar); font-size:12px }
.criteria { border-bottom:1px solid var(--ui-line); color:var(--ui-label); overflow-wrap:anywhere }
.criteria span { border-left:1px solid var(--ui-line); padding-left:6px }
header small { color:var(--ui-muted); font-size:11px }
.criteria, header, p { display:flex; align-items:center; flex-wrap:wrap; gap:6px; padding:4px 6px }
.pager { display:flex; gap:5px; align-items:center; margin-left:auto }
header span { margin-right:auto; color:var(--ui-muted) }
.line { display:grid; grid-template-columns:170px 165px repeat(2,minmax(0,1fr)); gap:4px; padding:4px 6px; border-bottom:1px solid var(--ui-line); background:white; overflow-wrap:anywhere }
.heading { background:var(--ui-heading); color:var(--ui-label); font-weight:600 }
a strong { color:#1551ac }
a:hover, a:focus-visible { background:#edf5ff }
@container (max-width:890px) {
  .line { grid-template-columns:repeat(2,minmax(0,1fr)) }
  .heading { display:none }
  header small { order:1; flex-basis:100% }
}
@container (max-width:380px) {
  .line strong, .line time { grid-column:1/-1 }
}
</style>
