<script setup lang="ts">
import { scheduleChange, scheduleOptions, schedulePatch, validSchedule,
  type ScheduleColumn, type ReportSchedule, type ScheduleValues } from '#shared/nativeReportSchedule'

const props = defineProps<{ report: {id:number,name:string|null} }>()
const emit = defineEmits<{ close:[], saved:[] }>()
const { t, locale } = useUiLanguage()
const query = {id:props.report.id}
const path = '/api/native-report-schedule'
const original = shallowRef<ReportSchedule>()
const form = ref<ScheduleValues>()
const saving = ref(false)
const warning = ref('')
const mode = computed(() => original.value && form.value && scheduleOptions(original.value.type,form.value))
const patch = computed(() => original.value && form.value
  ? schedulePatch(original.value.type,original.value.values,form.value) : {})
const locked = (key:ScheduleColumn) => !original.value?.fields.includes(key)
function optionalNumber(event:Event) {
  const input=event.target as HTMLInputElement
  return input.value==='' ? null : input.valueAsNumber
}
const dayLabels = computed(() => {
  const formatter=new Intl.DateTimeFormat(locale.value,{weekday:'short',timeZone:'UTC'})
  // VoIPmonitor numbers weekdays from Sunday (1).
  return [2,3,4,5,6,7,1].map(id=>({id:String(id),label:formatter.format(Date.UTC(2023,0,id))}))
})
const weekdays = computed({
  get:()=>form.value?.at_day_of_week?.split(',') ?? [],
  set:(days:string[])=>{ if (form.value) form.value.at_day_of_week=days.sort().join(',') || null },
})
const time = computed({
  get:()=>{
    const data=form.value
    return data?.at_hour==null || data.at_min==null ? '' :
      [data.at_hour,data.at_min].map(n=>String(n).padStart(2,'0')).join(':')
  },
  set:(value:string)=>{
    if (!form.value) return
    const [hour,minute]=value.split(':')
    form.value.at_hour=value ? Number(hour) : null
    form.value.at_min=value ? Number(minute) : null
  },
})
function switchMode() {
  const data=form.value
  if (!data) return
  if (data.at_or_every==='every') {
    if (data.every_min==null && !locked('every_min')) data.every_min=60
  } else if (!time.value && !locked('at_hour') && !locked('at_min')) time.value='00:01'
}
onMounted(async()=>{
  try {
    const result=await $fetch<ReportSchedule>(path,{query,retry:0})
    original.value=result
    form.value={...result.values}
  } catch { warning.value='Не удалось загрузить настройки отчёта.' }
})
async function save() {
  const data=original.value
  if (!data || !form.value || saving.value || !Object.keys(patch.value).length) return
  const parsed=scheduleChange.safeParse({revision:data.revision,patch:patch.value})
  if (!parsed.success || !validSchedule(data.type,form.value)) {
    warning.value='Проверьте время, период и получателей. Укажите адрес или почтовую группу.'
    return
  }
  saving.value=true
  warning.value=''
  try {
    await $fetch(path,{method:'PUT',query,body:parsed.data,retry:0})
    emit('saved')
  } catch (e) {
    warning.value=[403,409].includes((e as {statusCode?:number}).statusCode ?? 0)
      ? 'Отчёт или права изменились. Отмените правку и обновите список.'
      : 'Не удалось сохранить изменения.'
  } finally { saving.value=false }
}
</script>

<template>
  <NativeReportDialog title="Расписание и получатели" :report="report" :dirty="!!Object.keys(patch).length" :saving="saving"
    :warning="warning" @save="save" @close="emit('close')">
    <fieldset v-if="form && original && mode" :disabled="saving" @input="warning = ''">
      <label v-if="mode.interval">{{ t('Запуск') }}
        <select v-model="form.at_or_every" :disabled="locked('at_or_every')" @change="switchMode">
          <option value="at">{{ t('По времени') }}</option><option value="every">{{ t('Интервал') }}</option>
        </select>
      </label>
      <div v-if="!mode.every && locked('at_hour') !== locked('at_min')" class="hours">
        <label>{{ t('Часы') }}<input v-model.number="form.at_hour" type="number" min="0" max="23" :disabled="locked('at_hour')" required /></label>
        <label>{{ t('Минуты') }}<input v-model.number="form.at_min" type="number" min="0" max="59" :disabled="locked('at_min')" required /></label>
      </div>
      <label v-else-if="!mode.every">{{ t('Время запуска') }}
        <input v-model="time" type="time" :disabled="locked('at_hour')" required />
      </label>
      <template v-else>
        <label>{{ t('Каждые, мин') }}
          <input v-model.number="form.every_min" type="number" min="1" max="1440" :disabled="locked('every_min')" required />
        </label>
        <label v-if="mode.offset">{{ t('Смещение, мин') }}
          <input :value="form.every_interval_offset_min" type="number" min="0" max="120" :disabled="locked('every_interval_offset_min')"
            @input="form.every_interval_offset_min=optionalNumber($event)" />
        </label>
        <div class="hours">
          <label>{{ t('С часа') }}<input :value="form.at_hour_of_day_from" type="number" min="0" max="23" :disabled="locked('at_hour_of_day_from')"
            @input="form.at_hour_of_day_from=optionalNumber($event)" /></label>
          <label>{{ t('До часа') }}<input :value="form.at_hour_of_day_to" type="number" min="0" max="23" :disabled="locked('at_hour_of_day_to')"
            @input="form.at_hour_of_day_to=optionalNumber($event)" /></label>
        </div>
      </template>
      <label>{{ t('Часовой пояс') }}
        <select v-model="form.timezone" :disabled="locked('timezone')">
          <option :value="null">—</option>
          <option v-if="form.timezone && !timeZones.includes(form.timezone)" :value="form.timezone">{{ form.timezone }}</option>
          <option v-for="zone in timeZones" :key="zone" :value="zone">{{ zone }}</option>
        </select>
      </label>
      <label>{{ t('День месяца') }}
        <input :value="form.at_day_of_month" type="number" min="1" max="31" :disabled="locked('at_day_of_month') || !!form.at_day_of_week"
          @input="form.at_day_of_month=optionalNumber($event)" />
      </label>
      <div class="full">{{ t('Дни недели') }}
        <div class="week">
          <label v-for="day in dayLabels" :key="day.id"><input v-model="weekdays" type="checkbox" :value="day.id"
            :disabled="locked('at_day_of_week') || !!form.at_day_of_month" />{{ day.label }}</label>
        </div>
      </div>
      <div v-if="mode.period" class="full period">
        <label>{{ t('Период') }}
          <select v-model="form.report_whole_month" :disabled="locked('report_whole_month')">
            <option :value="null">{{ t('Последние дни') }}</option>
            <option value="current">{{ t('Текущий месяц') }}</option>
            <option value="previous">{{ t('Предыдущий месяц') }}</option>
          </select>
        </label>
        <label>{{ t('Период, дней') }}
          <input v-model.number="form.report_last_days" type="number" min="1" max="365" required :disabled="locked('report_last_days') || !!form.report_whole_month" />
        </label>
      </div>
      <label v-if="original.groups.length || form.cb_email_groups_id" class="full">{{ t('Почтовая группа') }}
        <select v-model="form.cb_email_groups_id" :disabled="locked('cb_email_groups_id')">
          <option :value="null">{{ t('Без группы') }}</option>
          <option v-if="form.cb_email_groups_id && !original.groups.some(g=>g.id===form?.cb_email_groups_id)" :value="form.cb_email_groups_id" disabled>#{{ form.cb_email_groups_id }}</option>
          <option v-for="group in original.groups" :key="group.id" :value="group.id">{{ group.name }} · #{{ group.id }}</option>
        </select>
      </label>
      <label class="full">{{ t('Получатели') }}
        <textarea :value="form.email ?? ''" :placeholder="t('По одному адресу в строке')" rows="3" maxlength="65535"
          :disabled="locked('email')" @input="form.email=($event.target as HTMLTextAreaElement).value || null" />
      </label>
      <span class="full">{{ t('Отчёт останется отключённым. Письма отправляться не будут.') }}</span>
    </fieldset>
    <p v-else-if="!warning" role="status">{{ t('Загрузка…') }}</p>
  </NativeReportDialog>
</template>

<style scoped>
fieldset { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:9px; min-width:0; min-height:0; overflow:auto; margin:0; padding:11px; border:0 }
label { display:grid; min-width:0; gap:4px }
.full { grid-column:1 / -1 }
.period { display:grid; grid-template-columns:minmax(0,1fr) minmax(100px,32%); gap:9px }
.week,.hours { display:flex; gap:6px; justify-content:space-between }
.week { margin-top:4px; flex-wrap:wrap }
.week label { display:flex; align-items:center; min-height:25px; cursor:pointer }
.week input { margin:0 }
input:not([type=checkbox]), select, textarea { box-sizing:border-box; width:100%; min-width:0; height:28px; border:1px solid var(--ui-line); padding:3px 4px; border-radius:3px; font:inherit }
textarea { height:auto; resize:vertical }
fieldset :is(input,textarea,select):disabled { color:var(--ui-muted); background:var(--ui-toolbar); cursor:not-allowed }
span, p { color:var(--ui-muted) }
p { margin:10px }
@media (max-width: 430px) {
  fieldset { gap:7px; padding:9px }
  .week label { flex-direction:column-reverse; flex:1 }
}
</style>
