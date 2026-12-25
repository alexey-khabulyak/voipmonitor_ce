<script setup lang="ts">
import { Plus, Trash2 } from '@lucide/vue'
import { bindingLimit, effectiveSensorCount, type BindingSensor, type BindingRights, type SensorBinding } from '#shared/nativeAccess'

const props=defineProps<{
  catalog:BindingSensor[]
  rights:BindingRights
  inherited?:SensorBinding[]|null
  groupName?:string
  busy:boolean
}>()
const rows=defineModel<SensorBinding[]>({required:true})
const {t}=useUiLanguage()
const selection=ref<number|null>(null)
const byId=computed(()=>new Map(props.catalog.map(s=>[s.id,s])))
const used=computed(()=>new Set(rows.value.map(r=>r.sensorId)))
const available=computed(()=>props.catalog.filter(s=>!used.value.has(s.id)))
const count=computed(()=>effectiveSensorCount(rows.value,props.inherited??[]))
function label(sensor:BindingSensor) {
  return sensor.name ? '#'+sensor.number+' · '+sensor.name : '#'+sensor.number
}
function add() {
  const sensorId=selection.value
  if(!sensorId || used.value.has(sensorId) || !props.rights.add || rows.value.length>=bindingLimit) return
  rows.value.push({sensorId,description:''})
  selection.value=null
}
</script>

<template>
  <details class="binding-editor">
    <summary class="vm-bar">
      <b>{{ t('Разрешённые сенсоры') }}</b>
      <span v-if="inherited===null">{{ t('Привязки группы недоступны.') }}</span>
      <span v-else :class="{failed:count>bindingLimit}">{{ count?t('Выбрано сенсоров: {n}',{n:count}):t('Все сенсоры') }}</span>
    </summary>
    <fieldset :disabled="busy || inherited===null">
      <div v-if="groupName" class="inherited">
        <b>{{ t('От группы «{name}»',{name:groupName}) }}</b>
        <span v-for="row in inherited" :key="row.id" class="inherited-item">
          {{ byId.has(row.sensorId)?label(byId.get(row.sensorId)!):'—' }}
          <span v-if="row.description"> · {{ row.description }}</span>
        </span>
        <span v-if="!inherited?.length">—</span>
      </div>
      <b v-if="groupName">{{ t('Личные привязки') }}</b>
      <div v-for="(row,i) in rows" :key="row.id??'new-'+i" class="binding">
        <select v-model="row.sensorId" name="sensor_id" class="control" :aria-label="t('Сенсор')"
                :disabled="!!row.id && !rights.editSensor" @change="selection=null">
          <option v-for="sensor in catalog" :key="sensor.id" :value="sensor.id"
                  :disabled="sensor.id!==row.sensorId && used.has(sensor.id)">{{ label(sensor) }}</option>
        </select>
        <input v-model="row.description" class="control" name="sensor_description" maxlength="256" type="text"
               :readonly="row.id?!rights.editDescription:!rights.insertDescription"
               :aria-label="t('Описание')" :placeholder="t('Описание')">
        <button v-if="!row.id || rights.remove" type="button" class="action remove-binding"
                :aria-label="t('Удалить привязку сенсора')+' #'+byId.get(row.sensorId)?.number"
                :title="t('Удалить привязку сенсора')" @click="rows.splice(i,1)"><Trash2 :size="14"/></button>
      </div>
      <div v-if="rights.add && available.length && rows.length<bindingLimit" class="add-row">
        <select v-model="selection" class="control" name="add_sensor" :aria-label="t('Выберите сенсор')">
          <option :value="null" disabled>{{ t('Выберите сенсор') }}</option>
          <option v-for="sensor in available" :key="sensor.id" :value="sensor.id">{{ label(sensor) }}</option>
        </select>
        <button type="button" class="action add-binding" :disabled="!selection" @click="add"><Plus :size="14"/>{{ t('Добавить') }}</button>
      </div>
      <span class="hint">{{ t('Личные сенсоры и сенсоры основной группы объединяются. Если оба списка пусты, доступны все сенсоры.') }}</span>
    </fieldset>
  </details>
</template>

<style scoped>
summary { cursor:pointer }
summary::before { content:'▸' }
details[open] summary::before { content:'▾' }
fieldset { display:grid; gap:5px; padding:7px 10px; min-width:0; border:0; margin:0 }
.inherited,.inherited-item { display:flex; flex-wrap:wrap; gap:4px 12px; min-width:0; overflow-wrap:anywhere }
.inherited-item,.hint { color:var(--ui-muted) }
.binding,.add-row { display:grid; grid-template-columns:minmax(0,320px) minmax(0,440px) auto; gap:5px; justify-content:start }
.add-row { grid-template-columns:minmax(0,320px) auto }
.control { min-width:0; width:100%; text-overflow:ellipsis }
@container (max-width:560px) {
  .binding { grid-template-columns:minmax(0,1fr) auto }
  .binding input { grid-column:1 }
  .remove-binding { grid-column:2; grid-row:1 }
}
</style>
