<script setup lang="ts">
import { RefreshCw, CalendarClock } from '@lucide/vue'
import type { InternalApi } from 'nitropack/types'

type Usage = InternalApi['/api/storage/reports']['get'] | InternalApi['/api/storage/alerts']['get']
const { t, locale } = useUiLanguage()
const { zoneLabel, formatTime } = useTimeZone()
const connection = useState<string>('connection')
useHead(() => ({ title: t('Хранилище WebUI') + ' · VoIPmonitor' }))
const sources = (['reports', 'alerts'] as const)
const rows = shallowRef<Usage[]>([])
const errors = ref<string[]>([])
const busy = ref(false)
const exact = ref(false)
const total = computed(() => rows.value.reduce((sum, row) => sum + row.totalBytes, 0))
const updated = computed(() => Math.max(...rows.value.map(row => row.updated)))
const controller = new AbortController()

function bytes(value: number) {
  const units = ['Б', 'КиБ', 'МиБ', 'ГиБ']
  let unit = 0
  while (!exact.value && value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return value.toLocaleString(locale.value, { maximumFractionDigits: 2 }) + ' ' + t(units[unit]!)
}

async function refresh() {
  if (busy.value) return
  busy.value = true
  connection.value = 'Подключение'
  const options = { signal: controller.signal, retry: 0, timeout: 10000 }
  const snapshots = await Promise.all(sources.map(async source => {
    try {
      return source === 'reports' ? await $fetch('/api/storage/reports', options) : await $fetch('/api/storage/alerts', options)
    } catch { return null }
  }))
  if (controller.signal.aborted) return
  errors.value = []
  const data: Usage[] = []
  snapshots.forEach((snapshot, i) => {
    if (snapshot) data.push(snapshot)
    else errors.value.push(sources[i] === 'reports' ? 'Не удалось проверить хранилище отчётов.' : 'Не удалось проверить хранилище оповещений.')
  })
  rows.value = data
  connection.value = !errors.value.length ? 'На связи' : data.length ? 'Есть отключения' : 'Ошибка связи'
  busy.value = false
}
onMounted(refresh)
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <main class="compact-ui vm-list storage">
    <header class="vm-bar">
      <h1>{{ t('Хранилище WebUI') }}</h1>
      <button class="action primary" :disabled="busy" @click="refresh"><RefreshCw :size="14" />{{ t('Обновить') }}</button>
      <NuxtLink class="action" to="/scheduler"><CalendarClock :size="14" />{{ t('Планировщик') }}</NuxtLink>
      <output aria-live="polite">
        <template v-if="busy">{{ t('Проверяем хранилище…') }}</template>
        <template v-else-if="rows.length">{{ t('Обновлено в') }} {{ formatTime(updated, true) }} {{ zoneLabel }}</template>
      </output>
    </header>
    <div v-if="rows.length" class="vm-bar">
      <strong v-if="!errors.length">{{ t('Общий размер') }} · {{ bytes(total) }}</strong>
      <label><input v-model="exact" type="checkbox">{{ t('В байтах') }}</label>
    </div>
    <p v-for="message in errors" :key="message" class="vm-bar failed" role="alert">{{ t(message) }}</p>
    <div class="vm-scroll">
      <table v-if="rows.length" :aria-label="t('Хранилище WebUI')">
        <thead><tr>
          <th>{{ t('История') }}</th>
          <th>{{ t('Записей') }}</th>
          <th>{{ t('Первая запись') }}</th>
          <th>{{ t('Последняя запись') }}</th>
          <th>{{ t('Размер индекса') }}</th>
          <th>{{ t('Общий размер') }}</th>
        </tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.source">
            <td class="vm-name">
              <NuxtLink :to="row.source === 'reports' ? '/reports?view=schedule' : '/alerts'">{{ t(row.source === 'reports' ? 'Запуски отчётов' : 'События оповещений') }}</NuxtLink>
            </td>
            <td :data-label="t('Записей / лимит')">
              <div class="count">{{ row.entries }}<template v-if="row.limit"> / {{ row.limit }}</template>
                <span v-if="row.limit" aria-hidden="true"><i :style="{ width: Math.min(100, row.entries / row.limit * 100) + '%' }" /></span>
              </div>
            </td>
            <td :data-label="t('Первая запись')">{{ row.oldest == null ? '—' : formatTime(row.oldest, true) }}</td>
            <td :data-label="t('Последняя запись')">{{ row.newest == null ? '—' : formatTime(row.newest, true) }}</td>
            <td :data-label="t('Размер индекса')">{{ bytes(row.indexBytes) }}</td>
            <td :data-label="t('Общий размер')"><strong>{{ bytes(row.totalBytes) }}</strong></td>
          </tr>
        </tbody>
      </table>
      <div v-if="rows.length && !errors.length && rows.every(row => !row.entries)" class="vm-empty">{{ t('История пока пуста') }}</div>
      <div class="vm-bar notes">
        <p>{{ t('Срок хранения в днях не задан. Когда достигнут лимит, каждая новая запись заменяет самую старую.') }}</p>
        <p>{{ t('Проверка не удаляет данные.') }}</p>
      </div>
    </div>
  </main>
</template>

<style scoped>
.storage .failed { color:#bb3447 }
output { margin-left:auto }
label, .count { display:flex; align-items:center; gap:6px }
.count { flex-wrap:wrap }
.count span { display:block; height:5px; background:#e2ebf5; width:52px }
.count i { display:block; height:100%; background:#3576ca }
.storage :is(th,td) { white-space:normal; overflow-wrap:anywhere }
td a { color:#155ba8; font-weight:600 }
td a:hover { text-decoration:underline }
.notes p { width:100% }
.storage .notes { padding-block:10px }
@container (max-width:890px) {
  output { margin-left:0 }
  .storage td.vm-name { grid-column:1/-1 }
  .storage td[data-label] { grid-template-columns:115px minmax(0,1fr) }
}
</style>
