<script setup lang="ts">
import type { NativeDirectory,NativeRemoval,RemovalPlan } from '#shared/nativeAccess'
const props=defineProps<{plan:RemovalPlan,directory:NativeDirectory,busy:boolean}>()
const emit=defineEmits<{cancel:[],confirm:[NativeRemoval]}>()
const { t }=useUiLanguage()
const target=computed(()=>props.directory[props.plan.kind==='user'?'users':'groups'].find(r=>r.id===props.plan.id))
const owned=computed(()=>props.plan.alerts.length + props.plan.reports.length)
const recipient=ref<number|'unassign'|'erase'>()
const candidates=computed(()=>props.directory.users.filter(u=>u.id!==props.plan.id && u.enabled && !u.protected &&
  (!u.group || props.directory.groups.some(g=>g.id===u.group && g.enabled))))
function confirm() {
  const {kind,id,confirmation,blockers}=props.plan
  if(!target.value || blockers.length || props.busy || (owned.value && !recipient.value)) return
  emit('confirm',{action:'delete',kind,id,revision:props.directory.revision,confirmation,...typeof recipient.value==='number'?{reassign:recipient.value}:{disposition:recipient.value}})
}
</script>

<template>
  <form class="removal" @submit.prevent="confirm" @keydown.esc="!busy && emit('cancel')">
    <div class="vm-bar">
      <strong>{{ t(plan.kind==='user'?'Удаление пользователя':'Удаление группы') }}</strong>
      <span>#{{ plan.id }} · {{ target?.name }}</span>
    </div>
    <div class="vm-scroll">
      <section>
        <p v-if="plan.blockers.length" role="alert" class="failed">{{ t('Удаление заблокировано') }} · {{ plan.blockers.map(k=>t(k)).join(', ') }}</p>
        <p v-else>{{ t('Запись и перечисленные личные данные будут удалены без возможности восстановления.') }}</p>
        <p v-if="!plan.blockers.length && plan.counts['Журнал аудита']" class="failed">{{ t('Записи аудита пользователя также будут удалены.') }}</p>
        <p v-if="!plan.blockers.length && plan.counts['Заметки CDR']">{{ t('Заметки CDR сохранятся без ссылки на профиль.') }}</p>
        <dl v-if="Object.keys(plan.counts).length">
          <div v-for="(n,k) in plan.counts" :key="k"><dt>{{ t(k) }}</dt><dd>{{ n }}</dd></div>
        </dl>
        <template v-for="(list,k) in {'Оповещения':plan.alerts,'Отчёты':plan.reports}" :key="k">
          <h4 v-if="list.length">{{ t(k) }} ({{ list.length }})</h4>
          <div v-for="item in list" :key="item">{{ item }}</div>
        </template>
        <label v-if="owned && !plan.blockers.length">{{ t('Оповещения и отчёты пользователя') }}
          <select v-model="recipient" required class="control" :disabled="busy">
            <option disabled :value="undefined">{{ t('Выберите действие') }}</option>
            <option v-if="plan.transfer" value="unassign">{{ t('Оставить без владельца') }}</option>
            <optgroup v-if="plan.transfer" :label="t('Передать оповещения и отчёты')">
              <option v-for="u in candidates" :key="u.id" :value="u.id">{{ u.name }}</option>
            </optgroup>
            <option v-if="plan.erase" value="erase">{{ t('Удалить все перечисленные оповещения и отчёты') }}</option>
          </select>
        </label>
        <p v-if="recipient==='erase'" class="failed">{{ t('Все перечисленные оповещения и отчёты будут удалены.') }}</p>
      </section>
    </div>
    <footer class="vm-bar">
      <button type="button" class="action" :disabled="busy" @click="emit('cancel')">{{ t('Отмена') }}</button>
      <button v-if="!plan.blockers.length" type="submit" class="action failed" :disabled="busy || !!owned && !recipient">{{ t('Удалить') }}</button>
    </footer>
  </form>
</template>

<style scoped>
.removal { display:flex; flex:1; min-height:0; flex-direction:column; overflow-wrap:anywhere }
section { padding:8px 12px; max-width:540px }
dl div { display:flex; justify-content:space-between; padding:4px 0; border-bottom:1px solid var(--ui-border) }
dd { font-weight:600 }
p, h4, dl { margin:6px 0 }
label { display:grid; gap:4px; margin-top:10px }
select { min-width:0; width:100% }
footer { justify-content:flex-end }
</style>
