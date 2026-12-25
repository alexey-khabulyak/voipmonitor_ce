<script setup lang="ts">
import { isupSequence, isupStates, ss7Query, ss7Ranges } from '#shared/ss7'
const { t }=useUiLanguage()
const { formatSensorTime,zoneLabel,zone } = useTimeZone()
const {can}=useAccess()
const more=ref(false),invalid=ref(false)
const extra=reactive<Record<string,string>>({})
const rangeTitles={cic:'CIC',opc:'OPC',dpc:'DPC',progress_time:'PDD',duration:'Длительность, с',connect_duration:'Разговор, с'}
const page=ref(1), filter=reactive({hours:24,number:'',cic:'',state:''})
const connection=useState('connection',()=>'Подключение')
useHead({title:'SS7 / ISUP · VoIPmonitor'})
const query=shallowRef<Record<string,unknown>>({hours:24})
const {data,status,error,refresh}=useFetch('/api/ss7',{query,retry:0})
const selected=ref('')
watch(status,s=>{connection.value=s==='success'?'На связи':s==='error'?'Ошибка':'Подключение'},{immediate:true})
function load(n:number) {
  const values:Record<string,string|number>={page:n,hours:filter.hours}
  for(const [k,v] of Object.entries({...filter,...extra})) if(v) values[k]=v
  if(extra.from || extra.to) {
    delete values.hours
    // The interval is entered in the selected time zone, like every other journal.
    try { for(const k of ['from','to']) if(extra[k]) values[k]=utcInstant(extra[k],zone.value) }
    catch { invalid.value=true; more.value=true; return }
  }
  invalid.value=!ss7Query.safeParse(values).success
  if(invalid.value) { more.value=true; return }
  selected.value=''
  page.value=n
  query.value=values
}
// Page through the applied query. Edits in the form wait for Apply.
function turn(n:number) {
  selected.value=''
  page.value=n
  query.value={...query.value,page:n}
}
watch(zone,(next,previous)=>{
  for(const k of ['from','to']) {
    if(!extra[k]) continue
    try { extra[k]=wallTime(Date.parse(utcInstant(extra[k],previous)),next) }
    catch { delete extra[k] }
  }
})
</script>
<template>
  <main class="compact-ui vm-list isup">
    <header class="vm-bar"><h1>SS7 / ISUP</h1>{{ zoneLabel }}
      <button class="action" :disabled="status==='pending'" @click="refresh()">{{ t('Обновить') }}</button>
    </header>
    <form class="vm-bar" @submit.prevent="load(1)">
      <label>{{ t('Период') }} <select v-model="filter.hours" :disabled="!!(extra.from || extra.to)" class="control"><option v-for="h in [1,24,168,720]" :key="h" :value="h">{{ h }} {{ t('ч') }}</option></select></label>
      <label>CIC <input v-model="filter.cic" class="control" pattern="[0-9]{1,5}" size="6"></label>
      <label>A / B <input v-model.trim="filter.number" class="control" maxlength="41" size="14"></label>
      <select v-model="filter.state" class="control" :aria-label="t('Статус')"><option value="">{{ t('Все') }}</option>
        <option v-for="(label,k) in isupStates" :key="k" :value="k">{{ t(label) }}</option></select>
      <button class="action" type="button" :aria-expanded="more" @click="more=!more">{{ t('Фильтры') }} · {{ Object.values(extra).filter(Boolean).length }}</button>
      <button class="action primary">{{ t('Применить') }}</button>
      <button class="action" type="button" :aria-label="t('Назад')" :disabled="page===1" @click="turn(page-1)">‹</button>{{ page }}
      <button class="action" type="button" :aria-label="t('Далее')" :disabled="!data?.more||page>=1000" @click="turn(page+1)">›</button>
      <div v-show="more" class="ranges">
        <label v-for="k in ['from','to']" :key="k">{{ (k==='from'?'≥ ':'< ')+zoneLabel }}
          <input v-model="extra[k]" type="datetime-local" step="1" class="control"></label>
        <label>{{ t('Сенсор') }}<input v-model="extra.sensor" class="control" inputmode="numeric" maxlength="5"></label>
        <label v-for="(k,i) in ['caller','called']" :key="k">{{ i===0?'A':'B' }}
          <input v-model.trim="extra[k]" class="control" maxlength="41" :placeholder="t('Номер')">
          <input v-model.trim="extra[k+'Country']" class="control" maxlength="5" :placeholder="t('Страна')"></label>
        <label v-for="k in ss7Ranges" :key="k">{{ t(rangeTitles[k]) }}
          <input v-if="k==='opc'||k==='dpc'" v-model.trim="extra[k]" class="control" placeholder="=" :aria-label="k+' ='">
          <input v-for="suffix in ['Min','Max']" :key="suffix" v-model.trim="extra[k+suffix]" class="control" inputmode="decimal"
                 :placeholder="suffix==='Min'?'≥':'<'" :aria-label="k+(suffix==='Min'?' ≥':' <')">
        </label>
        <button type="button" class="action" @click="Object.keys(extra).forEach(k=>delete extra[k]);filter.number=filter.state=filter.cic='';filter.hours=24;load(1)">{{ t('Сбросить') }}</button>
      </div>
    </form>
    <p v-if="error || invalid" class="vm-bar failed">{{ t('Проверьте фильтры и доступ к таблице SS7.') }}</p>
    <div v-else class="vm-scroll">
      <table><thead><tr><th>ID</th><th>IAM / REL</th><th>{{ t('Сенсор') }}</th><th>CIC</th><th>OPC → DPC</th><th>A → B</th>
        <th>{{ t('Статус') }}</th><th>{{ t('Длительность, с') }}</th><th>{{ t('Разговор, с') }}</th><th>PDD</th><th>REL</th><th>ISUP</th><th v-if="can('pcap')">PCAP</th></tr></thead>
        <tbody><template v-for="row in data?.rows" :key="row.ID+row.time_iam">
          <tr><td data-label="ID">#{{ row.ID }}</td><td data-label="IAM / REL"><button class="action" @click="selected=selected===row.ID+row.time_iam?'':row.ID+row.time_iam">{{ formatSensorTime(row.time_iam,true) }}</button>
              <small v-if="row.time_rel">{{ formatSensorTime(row.time_rel,true) }}</small></td>
            <td :data-label="t('Сенсор')">{{ row.id_sensor??'—' }}</td><td data-label="CIC">{{ row.cic??'—' }}</td><td data-label="OPC → DPC">{{ row.opc??'—' }} → {{ row.dpc??'—' }}<small>{{ row.src||'—' }} → {{ row.dst||'—' }}</small></td>
            <td data-label="A → B">{{ row.caller_number||'—' }} → {{ row.called_number||'—' }}</td><td :data-label="t('Статус')">{{ row.state?t(isupStates[row.state]):'—' }}</td>
            <td :data-label="t('Длительность, с')">{{ row.duration??'—' }}</td><td :data-label="t('Разговор, с')">{{ row.connect_duration??'—' }}</td><td data-label="PDD">{{ row.progress_time??'—' }}</td><td data-label="REL">{{ row.rel_cause_indicator??'—' }}</td><td data-label="ISUP">{{ row.last_message_type?.toUpperCase()||'—' }}</td>
            <td v-if="can('pcap')" data-label="PCAP"><a v-if="row.hasPcap" :href="'/api/ss7/pcap?id='+row.ID+'&date='+encodeURIComponent(row.time_iam)" download>PCAP</a><span v-else>—</span></td></tr>
          <tr v-if="selected===row.ID+row.time_iam" class="events"><td :colspan="can('pcap')?13:12">
            <span v-for="m in isupSequence(row)" :key="m.message">{{ m.message }} · {{ formatSensorTime(m.at) }}</span>
          </td></tr>
        </template></tbody>
      </table>
      <p v-if="status==='success'&&!data?.rows.length" class="vm-bar">{{ t('Нет данных') }}</p>
    </div>
  </main>
</template>
<style scoped>
.ranges { display:flex; flex:1 0 100%; gap:6px; flex-wrap:wrap; align-items:center; padding:4px 0 }
.ranges label { display:flex; align-items:center; gap:4px; flex-wrap:wrap; max-width:100% }
.ranges input { width:68px; min-width:0 }
.ranges input[type=datetime-local] { width:200px }
.isup form.vm-bar { flex-wrap:wrap; height:auto }
.isup small { display:block; font-size:11px; color:var(--ui-muted) }
.isup table { table-layout:auto; width:100%; border-collapse:collapse; white-space:nowrap }
.isup :is(td,th) { height:25px; padding:2px 6px; border-bottom:1px solid var(--ui-line); text-align:left }
.isup th { position:sticky; top:0; background:var(--ui-heading) }
.isup tbody tr:hover,.events { background:var(--ui-toolbar) }
.events span { display:inline-block; padding:4px 10px }
@container (max-width:890px) {
  .isup :is(td,th) { height:auto; padding:2px; border:0 }
  .isup table { white-space:normal }
  .isup td[data-label] > small { grid-column:2 }
  .events td { grid-column:1/-1 }
}
</style>
