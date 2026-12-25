<script setup lang="ts">
import { ChevronDown, ChevronUp } from '@lucide/vue'
import { summaryGroupLabels, summaryLayout, summaryMetricLabel, summarySelection, summarySortKeys,
  type SummaryCatalog } from '#shared/nativeReportSummary'
import type { ParameterColumn, ParameterValues } from '#shared/nativeReportParameters'

const props=defineProps<{catalog:SummaryCatalog,fields:ParameterColumn[]}>()
const form=defineModel<ParameterValues>({required:true})
const { t }=useUiLanguage()
const locked=(field:ParameterColumn)=>!props.fields.includes(field)
const layout=computed(()=>summaryLayout(form.value.cdr_sum_type))
const groups=computed(()=>{
  const options=Object.entries(summaryGroupLabels).map(([key,label])=>({key,name:t(label)}))
  options.splice(options.length-4,0,...props.catalog.headers)
  return options
})
const selected=computed(()=>summarySelection(form.value.cdr_sum_columns))
const columns=computed(()=>[...selected.value,...props.catalog.metrics.filter(key=>!selected.value.includes(key))])
const unsupported=computed(()=>selected.value.some(key=>!props.catalog.metrics.includes(key)))
const sorts=computed(()=>summarySortKeys(props.catalog.metrics.filter(key=>selected.value.includes(key))))
const label=(key:string)=>summaryMetricLabel(key,t)
const fixed=computed(()=>locked('cdr_sum_columns') || unsupported.value)
const list=ref<HTMLElement>()
function updateColumns(keys:string[],focus:string) {
  const values:ParameterValues={...form.value,cdr_sum_columns:keys.join(',') || null}
  if (!locked('cdr_sum_sort_by') && !summarySortKeys(keys).includes(String(values.cdr_sum_sort_by))) {
    values.cdr_sum_sort_by='cnt_all'
  }
  form.value=values
  nextTick(()=>{
    const row=Array.from(list.value?.children ?? []).find(el=>el.getAttribute('data-column')===focus)
    row?.scrollIntoView({block:'nearest'})
  })
}
function toggle(key:string) {
  const keys=selected.value.includes(key) ? selected.value.filter(k=>k!==key) : [...selected.value,key]
  updateColumns(keys,key)
}
function move(index:number,offset:number) {
  const keys=[...selected.value]
  const key=keys[index]!
  keys.splice(index,1)
  keys.splice(index+offset,0,key)
  updateColumns(keys,key)
}
function limit(event:Event) {
  const input=event.target as HTMLInputElement
  form.value={...form.value,cdr_sum_max_rows:input.value==='' ? null : input.valueAsNumber}
}
</script>

<template>
  <div class="summary">
    <label class="wide">{{ t('Группировка') }}
      <select id="cdr_sum_type" v-model="form.cdr_sum_type" :disabled="locked('cdr_sum_type')" required>
        <option v-if="!groups.some(g=>g.key===form.cdr_sum_type)" :value="form.cdr_sum_type">{{ form.cdr_sum_type || '—' }}</option>
        <option v-for="g in groups" :key="g.key" :value="g.key">{{ g.name }}</option>
      </select>
    </label>
    <template v-if="layout.preferences">
      <label>{{ t('Приоритет групп') }}
        <select id="group_pref_type" v-model="form.group_pref_type" :disabled="locked('group_pref_type')">
          <option :value="null">—</option>
          <option value="larger">{{ t('Большие группы') }}</option>
          <option value="smaller">{{ t('Малые группы') }}</option>
        </select>
      </label>
      <label class="preference">
        <input id="group_pref_by_filter" v-model="form.group_pref_by_filter" type="checkbox" :true-value="1" :false-value="0"
          :disabled="locked('group_pref_by_filter')" />{{ t('Приоритет групп из фильтра') }}
      </label>
    </template>
    <div v-if="layout.columns" class="wide">
      <div id="summary-columns">{{ t('Столбцы') }}</div>
      <div ref="list" class="columns" role="group" aria-labelledby="summary-columns">
        <div v-for="(key,i) in columns" :key="key" :data-column="key" :class="{selected:i<selected.length}">
          <label>
            <input type="checkbox" :checked="i<selected.length" :disabled="fixed || (locked('cdr_sum_sort_by') && form.cdr_sum_sort_by===key)"
              @change="toggle(key)" />{{ label(key) }}
          </label>
          <template v-if="i<selected.length && !fixed">
            <button type="button" class="action" :disabled="i===0" :aria-label="t('Переместить вверх')+' · '+label(key)"
              :title="t('Переместить вверх')" @click="move(i,-1)"><ChevronUp :size="14" /></button>
            <button type="button" class="action" :disabled="i===selected.length-1" :aria-label="t('Переместить вниз')+' · '+label(key)"
              :title="t('Переместить вниз')" @click="move(i,1)"><ChevronDown :size="14" /></button>
          </template>
        </div>
      </div>
      <p v-if="unsupported">{{ t('В отчёте есть недоступные показатели. Список столбцов доступен только для чтения.') }}</p>
    </div>
    <template v-if="layout.sort">
      <label>{{ t('Сортировка') }}
        <select id="cdr_sum_sort_by" v-model="form.cdr_sum_sort_by" :disabled="locked('cdr_sum_sort_by')">
          <option v-if="!sorts.includes(String(form.cdr_sum_sort_by))" :value="form.cdr_sum_sort_by">{{ form.cdr_sum_sort_by || '—' }}</option>
          <option v-for="key in sorts" :key="key" :value="key">{{ label(key) }}</option>
        </select>
      </label>
      <label>{{ t('Порядок сортировки') }}
        <select id="cdr_sum_sort_dir" v-model="form.cdr_sum_sort_dir" :disabled="locked('cdr_sum_sort_dir')">
          <option v-if="!form.cdr_sum_sort_dir" :value="null">—</option>
          <option value="ASC">{{ t('По возрастанию') }}</option>
          <option value="DESC">{{ t('По убыванию') }}</option>
        </select>
      </label>
      <label>{{ t('Максимум строк') }}
        <input id="cdr_sum_max_rows" type="number" min="0" max="10000" :disabled="locked('cdr_sum_max_rows')"
          :value="form.cdr_sum_max_rows" @input="limit" />
      </label>
    </template>
  </div>
</template>

<style scoped>
.summary { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:9px }
.wide { grid-column:1 / -1 }
.summary > label { display:grid; align-content:start; gap:4px; min-width:0 }
.summary > .preference { display:flex; align-items:center; gap:6px; align-self:end; min-height:27px }
select,input[type=number] { width:100%; min-width:0; height:27px; padding:2px 4px; border:1px solid var(--ui-line); border-radius:3px; font:inherit }
:disabled { color:var(--ui-muted); cursor:not-allowed }
input[type=checkbox] { margin:0; flex:none }
.columns { margin-top:4px; max-height:min(300px,36dvh); overflow:auto; border:1px solid var(--ui-line); border-radius:3px }
.columns > div,.columns label { display:flex; gap:4px; align-items:center; min-height:26px }
.columns > div { padding:0 4px 0 7px; border-bottom:1px solid var(--ui-line) }
.columns label { flex:1; min-width:0; overflow-wrap:anywhere; gap:7px; cursor:pointer; font-weight:400 }
.selected { background:var(--ui-toolbar) }
.columns .action { padding:2px 4px; min-height:21px; height:22px; flex:none }
p { color:var(--ui-muted); margin:5px 0 0 }
@media (max-width:400px) {
  .summary { grid-template-columns:minmax(0,1fr); gap:6px }
  .columns { max-height:26dvh }
  .columns > div,.columns label { min-height:32px }
  .columns .action { height:28px; min-width:30px }
}
</style>
