<script setup lang="ts">
import { RefreshCw } from '@lucide/vue'
import type { InternalApi } from 'nitropack/types'

type Snapshot = InternalApi['/api/scheduler/reports']['get'] | InternalApi['/api/scheduler/alerts']['get']
type Job = Snapshot['rows'][number]
const { t } = useUiLanguage()
const { zoneLabel, formatTime } = useTimeZone()
const connection = useState<string>('connection')
useHead(() => ({ title: t('Планировщик') + ' · VoIPmonitor' }))
const sources = (['reports', 'alerts'] as const)
const sourceNames = { reports: 'Отчёты', alerts: 'Оповещения' }
const links = { reports: '/reports?view=schedule', alerts: '/alerts' }
const rows = shallowRef<Job[]>([])
const updated = ref<number>()
const busy = ref(false)
const errors = ref<string[]>([])
const source = ref('all')
const state = ref('all')
const search = ref('')
const controller = new AbortController()

function name(job: Job) {
  return job.name
}
function frequency(job: Job) {
  return job.clock ?? (job.minutes ? job.minutes+' '+t('мин') : '—')
}
function result(job: Job) {
  return '—'
}
function failed(job: Job) { return job.result === 'failed' || job.result === 'limit' }
const visible = computed(() => {
  const query = search.value.trim().toLowerCase()
  return rows.value.filter(job => (source.value === 'all' || source.value === job.kind) &&
    (state.value === 'all' || (state.value === 'failed' ? failed(job) : job.enabled === (state.value === 'enabled'))) &&
    (!query || name(job).toLowerCase().includes(query)))
})

async function refresh() {
  if (busy.value) return
  busy.value = true
  connection.value = 'Подключение'
  const options = { signal: controller.signal, retry: 0, timeout: 10000 }
  const snapshots = await Promise.all(sources.map(async key => {
    try {
      return key === 'reports' ? await $fetch('/api/scheduler/reports', options) : await $fetch('/api/scheduler/alerts', options)
    } catch { return null }
  }))
  if (controller.signal.aborted) return
  errors.value = []
  const jobs: Job[] = []
  updated.value = undefined
  snapshots.forEach((snapshot, i) => {
    if (!snapshot) {
      errors.value.push(sources[i] === 'reports' ? 'Не удалось прочитать расписание отчётов.' : 'Не удалось прочитать расписание оповещений.')
      return
    }
    updated.value = Math.max(updated.value ?? 0, snapshot.updated)
    jobs.push(...snapshot.rows)
  })
  rows.value = jobs.sort((a, b) => (a.next ?? Infinity) - (b.next ?? Infinity))
  connection.value = !errors.value.length ? 'На связи' : updated.value ? 'Есть отключения' : 'Ошибка связи'
  busy.value = false
}
onMounted(refresh)
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <main class="compact-ui vm-list scheduler">
    <header class="vm-bar">
      <h1>{{ t('Планировщик') }}</h1>
      <span v-if="updated">{{ t('Всего') }} {{ rows.length }} · {{ t('Включено') }} {{ rows.filter(job => job.enabled).length }}</span>
      <button class="action primary" :disabled="busy" @click="refresh"><RefreshCw :size="14" />{{ t('Обновить') }}</button>
      <output aria-live="polite">
        <template v-if="busy">{{ t('Загрузка…') }}</template>
        <template v-else-if="updated">{{ t('Обновлено в') }} {{ formatTime(updated, true) }} {{ zoneLabel }}</template>
      </output>
    </header>
    <div class="vm-bar">
      <select v-if="sources.length > 1" v-model="source" class="control" :aria-label="t('Тип')">
        <option value="all">{{ t('Все типы') }}</option>
        <option v-for="key in sources" :key="key" :value="key">{{ t(sourceNames[key]) }}</option>
      </select>
      <select v-model="state" class="control" :aria-label="t('Статус')">
        <option value="all">{{ t('Все статусы') }}</option>
        <option value="enabled">{{ t('Включено') }}</option>
        <option value="disabled">{{ t('Отключено') }}</option>
        <option value="failed">{{ t('Ошибки') }}</option>
      </select>
      <input v-if="sources.includes('alerts')" v-model="search" class="control" type="search" maxlength="64"
             autocomplete="off" :aria-label="t('Название')" :placeholder="t('Название')">
      <button class="action" :disabled="!search && state === 'all' && source === 'all'"
              @click="search = ''; state = source = 'all'">{{ t('Сбросить') }}</button>
    </div>
    <p v-for="message in errors" :key="message" class="vm-bar failed" role="alert">{{ t(message) }}</p>
    <div class="vm-scroll">
      <div v-if="updated && !visible.length" class="vm-empty">
        <h2>{{ t(rows.length ? 'Нет совпадений' : 'Заданий пока нет') }}</h2>
        <div v-if="!rows.length" class="links">
          <NuxtLink v-for="key in sources" :key="key" :to="links[key]">{{ t(sourceNames[key]) }}</NuxtLink>
        </div>
      </div>
      <table v-else-if="visible.length" :aria-label="t('Планировщик')">
        <thead><tr>
          <th style="width:22%">{{ t('Задание') }}</th>
          <th style="width:11%">{{ t('Статус') }}</th>
          <th style="width:21%">{{ t('Периодичность') }}</th>
          <th>{{ t('Последний запуск') }}</th>
          <th>{{ t('Результат') }}</th>
          <th>{{ t('Следующий запуск') }}</th>
        </tr></thead>
        <tbody>
          <tr v-for="job in visible" :key="job.id">
            <td class="vm-name">
              <NuxtLink :to="links[job.kind]"><template v-if="job.kind === 'alerts'">{{ t('Оповещение') }} · </template>{{ name(job) }}</NuxtLink>
            </td>
            <td class="vm-status"><span class="vm-state" :class="{ online: job.enabled }">{{ t(job.enabled ? 'Включено' : 'Отключено') }}</span></td>
            <td :data-label="t('Периодичность')">{{ frequency(job) }}</td>
            <td :data-label="t('Последний запуск')">{{ job.last == null ? '—' : formatTime(job.last, true) }}</td>
            <td :data-label="t('Результат')" :class="{ failed: failed(job) || (job.kind === 'alerts' && job.active) }">{{ result(job) }}</td>
            <td :data-label="t('Следующий запуск')">
              <span v-if="job.next != null">{{ formatTime(job.next, true) }}<template v-if="updated && job.next <= updated"> · {{ t('Ожидает запуска') }}</template></span>
              <span v-else>—</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <footer class="vm-bar">
      <span>{{ t('Время следующего запуска плановое. Обновление списка не запускает задания.') }}</span>
      <span v-if="sources.includes('alerts')">{{ t('Для оповещений указан конец проверенного интервала. Тревога сохраняется при сбое проверки или нехватке данных.') }}</span>
    </footer>
  </main>
</template>

<style scoped>
.scheduler .control { width:auto }
.scheduler input.control { flex:1 1 152px; min-width:0; max-width:280px }
.scheduler .failed { color:#bb3447 }
output { margin-left:auto }
.scheduler :is(th,td) { white-space:normal; overflow-wrap:anywhere }
a { color:#155ba8; font-weight:600 }
a:hover { text-decoration:underline }
.links { display:flex; gap:12px }
@container (max-width:890px) {
  output { margin-left:0 }
  .scheduler td[data-label] { grid-template-columns:112px minmax(0,1fr) }
}
</style>
