<script setup lang="ts">
import { ChevronDown, ChevronUp } from '@lucide/vue'
import { hasChartCache, moveChart, trendIntervals, trendLabels, type ChartColumn, type ChartRow } from '#shared/nativeReportCharts'
import type { ParameterValues, ReportParameters } from '#shared/nativeReportParameters'

const props=defineProps<{original:ReportParameters}>()
const form=defineModel<ParameterValues>({required:true})
const rows=defineModel<ChartRow[]>('rows',{required:true})
const { t }=useUiLanguage()
const selected=ref(rows.value[0]?.id)
const active=computed(()=>rows.value.find(row=>row.id===selected.value))
const locked=(field:ChartColumn)=>!props.original.charts?.fields.includes(field)
const sizes=[['order_int','Порядок'],['chart_width','Ширина'],['chart_height','Высота']] as const
const trend=props.original.type!==11
const schedule=props.original.charts?.schedule
const intervals=schedule ? trendIntervals[schedule] : {}
const intervalName=(value?:string|null)=>value ? t(trendLabels[value as keyof typeof trendLabels]) : '—'
const output=([['chart_enable_shadow','Тени на графиках'],['send_pdf','Отправлять PDF'],['pdf_page_orientation','Альбомная ориентация']] as const)
  .filter(([key])=>!trend || key!=='chart_enable_shadow')
function numberInput(row:ChartRow, key:typeof sizes[number][0]|'chart_scale', event:Event) {
  const input=event.target as HTMLInputElement
  row[key]=input.value==='' ? null : input.valueAsNumber
}
function move(index:number,step:-1|1) {
  selected.value=rows.value[index]?.id
  rows.value=moveChart(rows.value,index,step)
}
</script>

<template>
  <div class="report-charts">
    <div class="options">
      <label v-for="[key,label] in output" :key="key">
        <input :id="key" v-model="form[key]" type="checkbox" :true-value="1" :false-value="0"
          :disabled="!original.fields.includes(key) || (key==='pdf_page_orientation' && !form.send_pdf)" />{{ t(label) }}
      </label>
      <label v-if="!trend">{{ t('Формат графиков в PDF') }}
        <select id="chart_pdf_image_format" v-model="form.chart_pdf_image_format"
          :disabled="!form.send_pdf || !original.fields.includes('chart_pdf_image_format')">
          <option v-if="!form.chart_pdf_image_format" :value="null" disabled>—</option>
          <option :value="1">SVG</option><option :value="2">PNG</option>
        </select>
      </label>
    </div>
    <slot v-if="original.type===115" />
    <p v-else-if="!original.charts">{{ t('Список графиков недоступен.') }}</p>
    <p v-else-if="!rows.length">{{ t('В отчёте нет графиков.') }}</p>
    <template v-else>
      <div class="entries">
        <div v-for="(row,i) in rows" :key="row.id" :class="{chosen:row.id===selected}">
          <button type="button" class="entry" :aria-pressed="row.id===selected" @click="selected=row.id">
            <span>{{ row.order_int ?? '—' }}</span>
            <span :title="row.description ?? ''">{{ row.description || '#' + row.id }}</span>
            <small>{{ trend ? intervalName(row.typeTimeInterval) : row.data_table?.toUpperCase() }}</small>
          </button>
          <input v-model="row.enabled" type="checkbox" :true-value="1" :false-value="0" :disabled="locked('enabled')"
            :aria-label="t('Включён') + ' · ' + (row.description || row.id)" />
          <button type="button" class="action up" :aria-label="t('Переместить вверх')" :disabled="!i || locked('order_int')" @click="move(i,-1)">
            <ChevronUp :size="14" />
          </button>
          <button type="button" class="action down" :aria-label="t('Переместить вниз')" :disabled="i===rows.length-1 || locked('order_int')" @click="move(i,1)">
            <ChevronDown :size="14" />
          </button>
        </div>
      </div>
      <div v-if="active" :key="active.id" class="editor">
        <label class="description">{{ t('Описание') }}
          <textarea id="chart-description" v-model="active.description" maxlength="256" rows="2" :disabled="locked('description')" />
        </label>
        <label v-for="[key,label] in sizes" :key="key">{{ t(label) }}
          <input :id="key" type="number" min="1" max="32767" :value="active[key]" :disabled="locked(key)"
            @input="numberInput(active,key,$event)" />
        </label>
        <template v-if="trend">
          <label class="interval">{{ t('Интервал времени') }}
            <select id="typeTimeInterval" v-model="active.typeTimeInterval"
              :disabled="!active.typeTimeInterval || !schedule || locked('typeTimeInterval')">
              <option v-if="!active.typeTimeInterval || !Object.hasOwn(intervals,active.typeTimeInterval)"
                :value="active.typeTimeInterval" disabled>{{ intervalName(active.typeTimeInterval) }}</option>
              <option v-for="(_,key) in intervals" :key="key" :value="key">{{ intervalName(key) }}</option>
            </select>
          </label>
          <label>{{ t('Масштаб') }}
            <input id="chart_scale" type="number" min="0.5" max="2" step="0.1" :value="active.chart_scale"
              :disabled="locked('chart_scale')" @input="numberInput(active,'chart_scale',$event)" />
          </label>
        </template>
      </div>
      <div v-if="active && !trend" class="options">
        <label><input id="previous_period" v-model="active.previous_period" type="checkbox" :true-value="1" :false-value="0"
          :disabled="locked('previous_period')" />{{ t('Предыдущий период') }}</label>
        <label v-if="hasChartCache(active)"><input id="use_cache" v-model="active.use_cache" type="checkbox" :true-value="1" :false-value="0"
          :disabled="locked('use_cache')" />{{ t('Использовать кэш') }}</label>
      </div>
    </template>
  </div>
</template>

<style scoped>
.options,.options label,.entries > div,.entry { display:flex; align-items:center; gap:5px }
.options { flex-wrap:wrap; gap:6px 12px; margin:4px 0 8px }
input[type=checkbox] { margin:0; flex:none }
.entries { border:1px solid var(--ui-line); border-radius:3px; max-height:min(28dvh,210px); overflow:auto }
.entries > div { min-height:28px; padding:2px 4px; gap:4px }
.entries > div + div { border-top:1px solid var(--ui-line) }
.entries .chosen { background:var(--ui-heading); box-shadow:inset 3px 0 var(--ui-accent,#285abc) }
.entry { font:inherit; border:0; background:none; text-align:left; color:inherit; flex:1; min-width:0; padding:4px; cursor:pointer }
.entry span:first-child { color:var(--ui-muted); font-variant-numeric:tabular-nums }
.entry span:nth-child(2) { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; flex:1 }
.entry small { color:var(--ui-muted); font-size:10px }
.entries .action { padding:2px 4px; height:23px; flex:none }
.editor { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:7px; margin:8px 0 }
.editor label { display:grid; gap:3px; min-width:0 }
.description { grid-column:1/-1 }
.interval { grid-column:span 2 }
input[type=number],select,textarea { min-width:0; font:inherit; padding:3px 5px; border:1px solid var(--ui-line); border-radius:3px }
textarea { resize:vertical }
:disabled { color:var(--ui-muted); cursor:not-allowed }
p { color:var(--ui-muted); margin:7px 0 }
@media (max-width:400px) {
  .entries .action { height:29px; width:29px }
  .entries { max-height:23dvh }
}
</style>
