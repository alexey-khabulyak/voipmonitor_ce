<script setup lang="ts">
import type { TimePeriod } from '#shared/timePeriods'

const period = defineModel<TimePeriod>({required:true})
const { t } = useUiLanguage()
const { labels } = usePeriodLabels()
const presets = [
  { label:'Рабочие часы', values:{weekday:[1,5],clock:['09:00','18:00']} },
  { label:'Выходные', values:{weekday:[6,7]} },
  { label:'Ночная смена', values:{clock:['22:00','06:00']} },
] satisfies {label:string,values:Omit<TimePeriod,'zone'>}[]
function preset(values:Omit<TimePeriod,'zone'>) {
  period.value={zone:period.value.zone,...structuredClone(values)}
}
</script>

<template>
  <div class="presets">
    <button v-for="p in presets" :key="p.label" class="action" type="button" @click="preset(p.values)">{{ t(p.label) }}</button>
  </div>
  <label class="zone">{{ t('Часовой пояс') }}
    <select v-model="period.zone" name="zone" class="control">
      <option v-if="!timeZones.includes(period.zone)">{{ period.zone }}</option>
      <option v-for="z in timeZones" :key="z">{{ z }}</option>
    </select>
  </label>
  <div class="period-grid">
    <span></span><b>{{ t('С') }}</b><b>{{ t('До') }}</b>
    <label><input type="checkbox" name="clock" :checked="!!period.clock"
      @change="period.clock=period.clock ? undefined : ['09:00','18:00']">{{ t('Время суток') }}</label>
    <input v-for="i in [0,1]" :key="i" type="time" class="control" required :disabled="!period.clock"
      :name="'clock'+i" :aria-label="t('Время суток')+' · '+t(i?'До':'С')" :value="period.clock?.[i] ?? ''"
      @input="period.clock && (period.clock[i]=($event.target as HTMLInputElement).value)">
    <template v-for="field in calendarFields" :key="field.key">
      <label><input type="checkbox" :name="field.key" :checked="!!period[field.key]"
        @change="period[field.key]=period[field.key] ? undefined : [1,field.max]">{{ t(field.title) }}</label>
      <select v-for="i in [0,1]" :key="i" class="control" :disabled="!period[field.key]" :name="field.key+i"
        :aria-label="t(field.title)+' · '+t(i?'До':'С')" :value="period[field.key]?.[i] ?? ''"
        @change="period[field.key] && (period[field.key]![i]=Number(($event.target as HTMLSelectElement).value))">
        <option v-if="!period[field.key]" value="">—</option>
        <option v-for="(label,index) in labels[field.key]" :key="index" :value="index+1">{{ label }}</option>
      </select>
    </template>
  </div>
  <p>{{ t('Время окончания не входит в интервал. Ночная смена относится к дню начала. Границы дат включены.') }}</p>
</template>

<style scoped>
.presets,.period-grid label,.zone { display:flex; align-items:center; gap:5px }
.presets { flex-wrap:wrap }
.zone { justify-content:space-between }
.zone select { width:65%; min-width:0 }
.period-grid { display:grid; grid-template-columns:1.2fr repeat(2,minmax(0,1fr)); align-items:center; gap:5px }
.period-grid .control { width:100%; min-width:0 }
.period-grid .control:disabled { background:var(--ui-toolbar); color:var(--ui-muted) }
p { color:var(--ui-label) }
@media (max-width:480px) {
  .period-grid { grid-template-columns:repeat(2,minmax(0,1fr)) }
  .period-grid label { grid-column:1/-1 }
  .period-grid span { display:none }
  .period-grid b { text-align:center }
}
</style>
