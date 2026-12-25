<script setup lang="ts">
import { grantKey, type ReportAccess, type ReportGrant } from '#shared/nativeReports'

const props = defineProps<{ report: {id:number, name:string|null} }>()
const emit = defineEmits<{ close:[], saved:[] }>()
const { t } = useUiLanguage()
const access = shallowRef<ReportAccess>()
const selected = ref(new Set<string>())
const filter = ref('')
const saving = ref(false)
const warning = ref('')
const query = {id:props.report.id}
const path = '/api/native-report-access'
const lists = computed(() => {
  const search = filter.value.trim().toLowerCase()
  return (['users','groups'] as const).flatMap(kind => {
    const source = access.value?.[kind]
    if (!source) return []
    const rows = source.filter(row => row.name.toLowerCase().includes(search) || String(row.id).includes(search))
    return [{kind, rows, prefix:kind === 'users' ? 'user_' : 'group_'}]
  })
})
const dirty = computed(() => access.value && (access.value.grants.length !== selected.value.size ||
  access.value.grants.some(g=>!selected.value.has(grantKey(g)))))
onMounted(async () => {
  try {
    const data = await $fetch<ReportAccess>(path,{query,retry:0})
    selected.value = new Set(data.grants.map(grantKey))
    access.value = data
  } catch { warning.value = 'Не удалось загрузить права на отчёт.' }
})
async function save() {
  if (!access.value || saving.value || !dirty.value) return
  warning.value = ''
  saving.value = true
  const grants = Array.from(selected.value,key=>{
    const [type,id] = key.split(':')
    return {type:type as ReportGrant['type'],id:Number(id)}
  })
  try {
    await $fetch(path,{method:'PUT',query,body:{revision:access.value.revision,grants},retry:0})
    emit('saved')
  } catch (e) {
    warning.value = [403,409].includes((e as {statusCode?:number}).statusCode ?? 0)
      ? 'Отчёт или права изменились. Отмените правку и обновите список.'
      : 'Не удалось сохранить изменения.'
  } finally { saving.value = false }
}
</script>

<template>
  <NativeReportDialog title="Права на отчёт" :report="report" :dirty="dirty" :saving="saving" :warning="warning"
    @save="save" @close="emit('close')">
    <template v-if="access">
      <input v-model="filter" type="search" autofocus :placeholder="t('Поиск')" :aria-label="t('Поиск')" />
      <div class="principals">
        <section v-for="list in lists" :key="list.kind">
          <div class="labels">
            <b>{{ t(list.kind==='users' ? 'Пользователи' : 'Группы') }}</b>
            <span>{{ t('Чтение') }}</span><span>{{ t('Изменение') }}</span>
          </div>
          <div v-for="row in list.rows" :key="row.id" class="principal">
            <span>{{ row.name }} <small>#{{ row.id }}</small></span>
            <label v-for="right in ['r','w']" :key="right">
              <input v-model="selected" type="checkbox" :value="list.prefix+right+':'+row.id" :disabled="saving"
                :aria-label="[t(right==='r' ? 'Чтение' : 'Изменение'),row.name,'#'+row.id].join(' ')" />
            </label>
          </div>
          <p v-if="!list.rows.length">{{ t('Нет данных') }}</p>
        </section>
      </div>
    </template>
    <p v-else-if="!warning" role="status">{{ t('Загрузка…') }}</p>
  </NativeReportDialog>
</template>

<style scoped>
input[type=search] { flex: none; margin: 8px; padding: 5px; border: 1px solid var(--ui-line); border-radius: 3px; font: inherit }
.principals { overflow: auto; overscroll-behavior: contain }
.labels, .principal { display: grid; align-items: center; grid-template-columns: minmax(0,1fr) 64px 78px; min-height: 29px; padding-left: 9px; border-bottom: 1px solid var(--ui-line) }
.labels { position: sticky; top: 0; background: var(--ui-toolbar); font-size: 11px }
.labels span { text-align: center }
.principal span { overflow-wrap: anywhere }
.principal:hover { background: #eef5ff }
.principal label { display: grid; place-items: center; cursor: pointer; min-height: 29px }
small, p { color: var(--ui-muted) }
p { margin: 9px }
</style>
