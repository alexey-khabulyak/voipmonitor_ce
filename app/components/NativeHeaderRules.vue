<script setup lang="ts">
import { Plus, Trash2 } from '@lucide/vue'
import { headerFormula, headerLevels, headerLimit, headerRows, type HeaderRow, type HeaderField } from '#shared/nativeHeaderRules'

const props=defineProps<{ fields:HeaderField[], label:string, disabled:boolean }>()
const rows=defineModel<HeaderRow[]>({required:true})
const {t}=useUiLanguage()
function fix(rows:HeaderRow[]) {
  for(const [index,row] of rows.entries()) row.level=Math.min(row.level,index?rows[index-1]!.level+1:0)
}
function change(index:number,level?:number) {
  if(props.disabled) return
  const next=rows.value.map(row=>({...row}))
  if(level===undefined) next.splice(index,1)
  else next[index]!.level=level
  fix(next)
  rows.value=next
}
function add() {
  const field=props.fields[0]
  if(!props.disabled && field && rows.value.length<headerLimit)
    rows.value=[...rows.value,{level:0,key:field.key,pattern:''}]
}
const formula=computed(()=>rows.value.length && headerRows.safeParse(rows.value).success ?
  headerFormula(rows.value,row=>'['+(props.fields.find(f=>f.key===row.key)?.name??'—')+' LIKE '+row.pattern+']',
    (items,op)=>'('+items.join(' '+t(op==='and'?'И':'ИЛИ')+' ')+')'):'')
</script>

<template>
  <fieldset class="header-rules" :disabled="disabled" :aria-label="label">
    <div class="vm-bar">
      <b>{{ label }}</b><span v-if="!rows.length">—</span>
      <button v-if="!disabled && rows.length<headerLimit" type="button" class="action" @click="add"><Plus :size="14"/>{{ t('Добавить') }}</button>
    </div>
    <div v-for="(row,i) in rows" :key="i" class="header-row">
      <select class="control" :value="row.level" :disabled="!i" :aria-label="t('Уровень условия')"
              @change="change(i,Number(($event.target as HTMLSelectElement).value))">
        <option v-for="n in (i?Math.min(headerLevels,rows[i-1]!.level+1)+1:1)" :key="n" :value="n-1">
          {{ i?(n-1)+' · '+t(n-1>rows[i-1]!.level?'И':'ИЛИ'):'—' }}
        </option>
      </select>
      <select class="control" :value="row.key" :aria-label="t('Заголовок SIP')"
              @change="rows=rows.map((r,j)=>i===j?{...r,key:($event.target as HTMLSelectElement).value}:r)">
        <option v-for="f in fields" :key="f.key" :value="f.key">{{ f.name }} · {{ f.key }}</option>
      </select>
      <input class="control" :value="row.pattern" maxlength="255" placeholder="sales%" :aria-label="t('Шаблон значения')"
             :aria-invalid="!headerRows.safeParse([{...row,level:0}]).success"
             @input="rows=rows.map((r,j)=>i===j?{...r,pattern:($event.target as HTMLInputElement).value}:r)">
      <button v-if="!disabled" type="button" class="action remove" :aria-label="t('Удалить условие')" @click="change(i)"><Trash2 :size="14"/></button>
    </div>
    <div v-if="formula" class="formula">{{ formula }}</div>
    <div v-if="rows.length && !disabled" class="hint">{{ t('Одинаковый уровень означает ИЛИ, вложенный — И. В шаблоне % заменяет любое число символов, _ заменяет один символ.') }}</div>
  </fieldset>
</template>

<style scoped>
.header-rules { display:grid; gap:4px; padding:0 10px 6px; min-width:0; border:0; margin:0 }
.header-row { display:grid; grid-template-columns:88px minmax(0,320px) minmax(0,340px) auto; gap:5px; justify-content:start }
.control { min-width:0; width:100%; text-overflow:ellipsis }
.control[aria-invalid=true] { border-color:#bd332a }
.formula,.hint { overflow-wrap:anywhere; color:var(--ui-muted) }
@container (max-width:560px) {
  .header-row { grid-template-columns:80px minmax(0,1fr) auto }
  .header-row input { grid-column:1/3 }
  .remove { grid-column:3; grid-row:1/3 }
}
</style>
