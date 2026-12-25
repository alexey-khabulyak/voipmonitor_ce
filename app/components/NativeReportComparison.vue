<script setup lang="ts">
import { ChevronDown, ChevronUp } from '@lucide/vue'
import { comparisonOrders, comparisonLabels, type ComparisonEditor, type ComparisonValues } from '#shared/nativeReportComparison'

const props=defineProps<{editor:ComparisonEditor}>()
const form=defineModel<ComparisonValues>({required:true})
const { t }=useUiLanguage()
const locked=(key:keyof ComparisonValues)=>!props.editor.fields.includes(key)
const sizes=[['limit','Максимум строк'],['chart_columns','Графиков в строке'],['chart_width','Ширина'],['chart_height','Высота']] as const
const selected=computed(()=>form.value.columns ?? [])
const metrics=computed(()=>[...selected.value,...props.editor.metrics.filter(k=>!selected.value.includes(k))])
const label=(key:string)=>t(comparisonLabels[key] ?? key)
const list=ref<HTMLElement>()
function update(columns:string[],key:string) {
  const values={...form.value,columns}
  if (!locked('sort_by') && !columns.includes(values.sort_by ?? ''))
    values.sort_by=props.editor.metrics.find(metric=>columns.includes(metric)) ?? null
  form.value=values
  nextTick(()=>list.value?.querySelector('[data-metric="'+key+'"]')?.scrollIntoView({block:'nearest'}))
}
function move(index:number,step:-1|1) {
  const keys=selected.value.slice()
  const key=keys[index]!
  keys.splice(index,1)
  keys.splice(index+step,0,key)
  update(keys,key)
}
function numberInput(key:typeof sizes[number][0],event:Event) {
  const input=event.target as HTMLInputElement
  form.value={...form.value,[key]:input.value==='' ? null : input.valueAsNumber}
}
</script>

<template>
  <div class="comparison">
    <label v-if="editor.destination && form.ip_side">{{ t('Сторона IP') }}
      <select id="ip_side" v-model="form.ip_side" :disabled="locked('ip_side')">
        <option value="src">{{ t('Источник') }}</option><option value="dst">{{ t('Назначение') }}</option>
      </select>
    </label>
    <label v-if="form.time_interval">{{ t('Интервал времени') }}
      <select id="time_interval" v-model="form.time_interval" :disabled="locked('time_interval')">
        <option value="today">{{ t('Сегодня') }}</option><option value="yesterday">{{ t('Вчера') }}</option>
      </select>
    </label>
    <template v-for="[key,title] in sizes" :key="key">
      <label v-if="key in form">{{ t(title) }}
        <input :id="key" type="number" min="1" max="2147483647" :value="form[key]" :disabled="locked(key)" @input="numberInput(key,$event)" />
      </label>
    </template>
    <label v-if="'view_whole_day' in form" class="whole wide">
      <input id="view_whole_day" v-model="form.view_whole_day" type="checkbox" :disabled="locked('view_whole_day')" />{{ t('Показывать весь день') }}
    </label>
    <div v-if="form.columns" ref="list" class="metrics wide" role="group" :aria-label="t('Столбцы')">
      <div v-for="(key,i) in metrics" :key="key" :data-metric="key" :class="{selected:i<selected.length}">
        <label><input type="checkbox" :checked="i<selected.length" :disabled="locked('columns')"
          @change="update(i<selected.length ? selected.filter(k=>k!==key) : [...selected,key],key)" />{{ label(key) }}</label>
        <template v-if="i<selected.length && !locked('columns')">
          <button type="button" class="action" :disabled="!i" :aria-label="t('Переместить вверх')+' · '+label(key)" @click="move(i,-1)"><ChevronUp :size="14" /></button>
          <button type="button" class="action" :disabled="i===selected.length-1" :aria-label="t('Переместить вниз')+' · '+label(key)" @click="move(i,1)"><ChevronDown :size="14" /></button>
        </template>
      </div>
    </div>
    <p v-else class="wide">{{ t('Список показателей недоступен и сохранится без изменений.') }}</p>
    <label v-if="'sort_by' in form" class="sort">{{ t('Сортировка') }}
      <select id="sort_by" v-model="form.sort_by" :disabled="!selected.length || locked('sort_by')">
        <option v-if="!form.sort_by" :value="null" disabled>—</option>
        <option v-for="key in selected" :key="key" :value="key">{{ label(key) }}</option>
      </select>
    </label>
    <label v-if="form.sort_dir" class="sort">{{ t('Порядок сортировки') }}
      <select id="sort_dir" v-model="form.sort_dir" :disabled="locked('sort_dir')" :title="t(comparisonOrders[form.sort_dir as keyof typeof comparisonOrders])">
        <option v-for="(title,key) in comparisonOrders" :key="key" :value="key">{{ t(title) }}</option>
      </select>
    </label>
  </div>
</template>

<style scoped>
.comparison { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:7px }
.wide { grid-column:1/-1 }
.comparison > label { display:grid; min-width:0; gap:3px }
select,input[type=number] { width:100%; min-width:0; height:26px; border:1px solid var(--ui-line); padding:2px 4px; border-radius:3px; font:inherit }
.metrics { border:1px solid var(--ui-line); border-radius:3px; max-height:min(230px,28dvh); overflow:auto }
.metrics > div,.metrics label,.comparison > .whole { display:flex; align-items:center; gap:5px }
.metrics > div { min-height:26px; padding:2px 5px; border-bottom:1px solid var(--ui-line) }
.metrics label { flex:1; font-weight:400; cursor:pointer }
.selected { background:var(--ui-toolbar) }
input[type=checkbox] { margin:0 }
.action { height:22px; padding:2px 4px }
p,:disabled { color:var(--ui-muted) }
@media (max-width:400px) {
  .sort { grid-column:1/-1 }
  .metrics { max-height:18dvh }
  .metrics > div,.action { min-height:29px }
  .action { width:29px }
}
</style>
