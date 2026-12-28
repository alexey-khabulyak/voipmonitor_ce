<script setup lang="ts">
import { RefreshCw, Network } from '@lucide/vue'
import type { InternalApi } from 'nitropack/types'

type Snapshot = InternalApi['/api/diagnostics']['get']
type Row = Snapshot['rows'][number]
const { t, locale } = useUiLanguage()
const { zoneLabel, formatTime } = useTimeZone()
useHead(() => ({ title: t('Диагностика') + ' · VoIPmonitor' }))
const connection = useState<string>('connection')
const snapshot = shallowRef<Snapshot>()
const busy = ref(false)
const failed = ref(false)
const controller = new AbortController()
const labels = {
  ok: 'На связи', offline: 'Нет связи', timeout: 'Превышено время ожидания',
  config: 'Ошибка настроек', empty: 'Нет активных', disabled: 'Отключён',
  registry: 'Ошибка настроек', denied: 'Нет доступа', schema: 'Недоступна схема CDR',
  tls: 'Ошибка TLS', reply: 'Неверный ответ',
} satisfies Record<Row['status'], string>

function skipped(row: Row) { return row.status === 'disabled' || row.status === 'empty' }
function detail(row: Row) {
  switch (row.status) {
    case 'ok': return row.source === 'mysql' ? t(row.tls ? 'Чтение CDR по TLS' : 'Чтение CDR без TLS') : 'getversion · AES'
    case 'disabled': return t('Сенсор отключён в WebUI')
    case 'empty': return t('Нет сенсоров в реестре')
    case 'registry': return t('Не удалось прочитать реестр сенсоров')
    case 'tls': return t('Проверьте сертификат сервера БД и доверенный центр сертификации')
    case 'denied': return t('Проверьте учётную запись БД и право чтения CDR')
    case 'schema': return t('Проверьте базу voipmonitor и таблицу cdr')
    case 'config': case 'reply': return t(row.source === 'mysql'
      ? 'Проверьте настройки подключения на сервере WebUI' : 'Проверьте адрес сенсора, порт и общий ключ Manager')
    default: return t('Проверьте доступность сервера и порта')
  }
}
const checked = computed(() => snapshot.value?.rows.filter(row => !skipped(row)) ?? [])
const online = computed(() => checked.value.filter(row => row.status === 'ok').length)
async function check() {
  if (busy.value) return
  busy.value = true
  failed.value = false
  snapshot.value = undefined
  connection.value = 'Подключение'
  try {
    const data = await $fetch('/api/diagnostics', { signal: controller.signal, retry: 0, timeout: 10000 })
    if (controller.signal.aborted) return
    snapshot.value = data
    connection.value = online.value === checked.value.length ? 'На связи' : online.value ? 'Есть отключения' : 'Ошибка связи'
  } catch {
    if (controller.signal.aborted) return
    failed.value = true
    connection.value = 'Ошибка связи'
  } finally { busy.value = false }
}
onMounted(check)
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <main class="compact-ui vm-list diagnostics">
    <header class="vm-bar">
      <h1>{{ t('Диагностика') }}</h1>
      <button class="action primary" :disabled="busy" @click="check"><RefreshCw :size="14" />{{ t('Проверить снова') }}</button>
      <NuxtLink class="action" to="/sensors"><Network :size="14" />{{ t('Сенсоры') }}</NuxtLink>
      <output aria-live="polite">
        <template v-if="busy">{{ t('Проверяем связь…') }}</template>
        <template v-else-if="snapshot">
          {{ t('Доступно {online} из {total}', { online, total: checked.length }) }}
          · {{ t('Проверено в') }} {{ formatTime(snapshot.updated, true) }} {{ zoneLabel }}
        </template>
      </output>
    </header>
    <p v-if="failed" class="vm-bar failed" role="alert">{{ t('Не удалось получить результаты диагностики.') }}</p>
    <div v-if="snapshot" class="vm-scroll">
      <table :aria-label="t('Проверка соединений')">
        <thead>
          <tr>
            <th style="width:20%">{{ t('Источник') }}</th>
            <th style="width:22%">{{ t('Статус') }}</th>
            <th style="width:11%">{{ t('Отклик') }}</th>
            <th style="width:14%">{{ t('Версия') }}</th>
            <th>{{ t('Результат') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in snapshot.rows" :key="row.source + row.sensor">
            <td class="vm-name">{{ row.source === 'mysql' ? (row.engine ?? 'MySQL / MariaDB') : 'Manager API' }}<template v-if="row.sensor"> · #{{ row.sensor }}</template></td>
            <td class="vm-status">
              <span class="vm-state" :class="{ online: row.status === 'ok', offline: !skipped(row) && row.status !== 'ok' }">{{ t(labels[row.status]) }}</span>
            </td>
            <td :data-label="t('Отклик')">{{ row.ms == null ? '—' : row.ms.toLocaleString(locale) + ' ' + t('мс') }}</td>
            <td :data-label="t('Версия')">{{ row.version || '—' }}</td>
            <td :data-label="t('Результат')">{{ detail(row) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p class="vm-bar">{{ t('Проверка выполняется при открытии и по кнопке. Лимит на подключение — 5 секунд. Настройки и данные звонков не меняются.') }}</p>
  </main>
</template>

<style scoped>
.diagnostics .failed { color:#bb3447 }
output { margin-left:auto }
td { white-space:normal; overflow-wrap:anywhere }
.vm-state::before { flex-shrink:0 }
@container (max-width:890px) {
  output { margin-left:0 }
  .diagnostics tbody tr { grid-template-columns:1fr }
  .diagnostics .vm-status { grid-area:auto; justify-self:start }
}
</style>
