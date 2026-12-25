<script setup lang="ts">
import { alertColumns, type AlertColumn, type ParameterColumn, type ParameterValues, type ReportAlerts } from '#shared/nativeReportParameters'

const props=defineProps<{catalog:ReportAlerts,fields:ParameterColumn[]}>()
const form=defineModel<ParameterValues>({required:true})
const { t }=useUiLanguage()
const size=30
const search=reactive({alerts_include_ids:'',alerts_exclude_ids:''})
const page=reactive({alerts_include_ids:0,alerts_exclude_ids:0})
const lists=computed(()=>alertColumns.map(key=>{
  const query=search[key].trim().toLowerCase()
  const items=query ? props.catalog.options.filter(o=>o.name.toLowerCase().includes(query)) : props.catalog.options
  const start=page[key]*size
  return {key,title:t(key==='alerts_include_ids' ? 'Включить' : 'Исключить'),
    selected:new Set(String(form.value[key] ?? '').split(',').filter(Boolean).map(Number)),
    locked:!props.fields.includes(key), unavailable:props.catalog.unavailable.includes(key),
    pages:Math.ceil(items.length/size), items:items.slice(start,start+size)}
}))
function update(key:AlertColumn, current?:Set<number>, id?:number) {
  const ids=new Set(current)
  if (id && !ids.delete(id)) ids.add(id)
  form.value={...form.value,[key]:[...ids].join(',') || null}
}
</script>

<template>
  <div class="alert-lists">
    <section v-for="{key,title,selected,locked,unavailable,pages,items} in lists" :id="key" :key="key" :aria-label="title">
      <div class="heading">
        <b>{{ title }}<template v-if="!unavailable"> ({{ selected.size }})</template></b>
        <button type="button" class="action" :disabled="locked || !selected.size" @click="update(key)">{{ t('Очистить') }}</button>
      </div>
      <p v-if="unavailable">{{ t('В списке есть недоступные оповещения. Список сохранится без изменений.') }}</p>
      <p v-else-if="!catalog.options.length">{{ t('Нет доступных оповещений.') }}</p>
      <template v-else>
        <input v-model="search[key]" type="search" :aria-label="t('Поиск')" :placeholder="t('Поиск')"
          @input="page[key]=0" @keydown.enter.prevent />
        <div class="choices">
          <label v-for="item in items" :key="item.id" :class="{selected:selected.has(item.id)}">
            <input type="checkbox" :value="item.id" :checked="selected.has(item.id)" :disabled="locked"
              @change="update(key,selected,item.id)" />
            {{ item.name || '#' + item.id }}
          </label>
          <p v-if="!items.length">{{ t('Ничего не найдено') }}</p>
        </div>
        <div v-if="pages>1" class="paging">
          <button type="button" class="action" :aria-label="t('Предыдущая страница')" :disabled="!page[key]" @click="page[key]--">‹</button>
          {{ page[key]+1 }} / {{ pages }}
          <button type="button" class="action" :aria-label="t('Следующая страница')" :disabled="page[key]+1>=pages" @click="page[key]++">›</button>
        </div>
      </template>
    </section>
  </div>
</template>

<style scoped>
.alert-lists { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px }
.heading,.paging,label { display:flex; align-items:center; gap:6px; min-height:27px }
.heading { justify-content:space-between; margin-bottom:4px }
.paging { justify-content:center; margin-top:4px }
.action { padding:2px 6px; height:23px }
input[type=search],.choices { width:100%; min-width:0; border:1px solid var(--ui-line); border-radius:3px }
input[type=search] { height:27px; padding:2px 5px; font:inherit }
.choices { margin-top:4px; max-height:36dvh; overflow:auto }
label { padding:3px 6px; overflow-wrap:anywhere; cursor:pointer; font-weight:400 }
input[type=checkbox] { margin:0; flex:none }
.selected,label:hover { background:var(--ui-toolbar) }
p { color:var(--ui-muted); margin:6px }
@media (max-width:400px) {
  .alert-lists { grid-template-columns:minmax(0,1fr) }
  .choices { max-height:24dvh }
  label,.action { min-height:30px }
}
</style>
