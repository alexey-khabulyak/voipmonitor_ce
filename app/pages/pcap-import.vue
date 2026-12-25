<script setup lang="ts">
import { ChevronLeft, ChevronRight, FileSearch, FolderOpen, X } from '@lucide/vue'
import { CaptureError, readPcap, type LocalPacket } from '~/lib/pcap-import'

const { t, locale } = useUiLanguage()
const { formatTime, zoneLabel } = useTimeZone()
useHead(() => ({ title: t('Импорт PCAP') + ' · VoIPmonitor' }))
const connection = useState<string>('connection')
onMounted(() => { connection.value = 'На связи' })

const input = ref<HTMLInputElement>()
const list = ref<HTMLElement>()
const filename = ref('')
const error = ref('')
const busy = ref(false)
const packets = shallowRef<LocalPacket[]>([])
const query = ref('')
const protocol = ref('')
const selected = ref(0)
const page = ref(0)
const limit = 100
let reader: AbortController | undefined

const protocols = computed(() => [...new Set(packets.value.map(p => p.protocol))].sort())
const filtered = computed(() => {
  const text = query.value.trim().toLowerCase()
  return packets.value.filter(p => (!protocol.value || p.protocol === protocol.value) &&
    (!text || p.source.includes(text) || p.destination.includes(text) ||
      p.callId?.toLowerCase().includes(text) || p.description.toLowerCase().includes(text)))
})
const offset = computed(() => page.value * limit)
const visible = computed(() => filtered.value.slice(offset.value, offset.value + limit))
watch([query, protocol], () => { page.value = 0 })
watch([query, protocol, page], () => {
  selected.value = 0
  list.value?.scrollTo(0, 0)
})

function closeFile() {
  reader?.abort()
  filename.value = error.value = query.value = protocol.value = ''
  packets.value = []
  page.value = selected.value = 0
  busy.value = false
}

onBeforeUnmount(closeFile)
async function openFile(file?: File) {
  if (!file) return
  closeFile()
  filename.value = file.name
  reader = new AbortController()
  const { signal } = reader
  busy.value = true
  try {
    const rows = await readPcap(file, signal)
    if (!signal.aborted) packets.value = rows
  } catch (e) {
    if (!signal.aborted) error.value = e instanceof CaptureError ? e.message : 'Не удалось прочитать файл PCAP.'
  } finally {
    if (!signal.aborted) busy.value = false
  }
}

function chooseFile() {
  const file = input.value?.files?.[0]
  if (input.value) input.value.value = ''
  openFile(file)
}
function toggle(id: number) {
  selected.value = selected.value === id ? 0 : id
}
</script>

<template>
  <main class="compact-ui vm-list" @dragover.prevent @drop.prevent="openFile($event.dataTransfer?.files[0])"
        @keydown.esc="selected = 0">
    <header class="vm-bar">
      <h1>{{ t('Импорт PCAP') }}</h1>
      <input ref="input" type="file" accept=".pcap,.cap,application/vnd.tcpdump.pcap" hidden @change="chooseFile">
      <button class="action primary" @click="input?.click()"><FolderOpen :size="14" />{{ t('Открыть PCAP') }}</button>
      <span v-if="filename" class="filename" :title="filename">{{ filename }}</span>
      <output aria-live="polite">
        <template v-if="busy">{{ t('Загрузка…') }}</template>
        <template v-else-if="packets.length">{{ t('Пакетов в файле') }} {{ packets.length.toLocaleString(locale) }}</template>
      </output>
      <button v-if="filename" class="action" @click="closeFile"><X :size="14" />{{ t('Закрыть файл') }}</button>
    </header>
    <p v-if="error" class="vm-bar failed" role="alert">{{ t(error) }}</p>
    <div v-if="!packets.length && !busy" class="vm-scroll">
      <div class="vm-empty">
        <FileSearch :size="24" />
        <h2>{{ t('Выберите или перетащите файл PCAP') }}</h2>
        <p>{{ t('Классический PCAP 2.4 без сжатия, до 32 МиБ и 100 000 пакетов.') }}</p>
        <p>{{ t('Файл остаётся в браузере. Записи в CDR не создаются.') }}</p>
        <p>{{ t('PCAP может содержать персональные данные. В просмотре SIP видны только выбранные заголовки.') }}</p>
      </div>
    </div>
    <template v-if="packets.length">
      <div class="vm-bar">
        <select v-model="protocol" class="control" :aria-label="t('Протокол')">
          <option value="">{{ t('Все протоколы') }}</option>
          <option v-for="name in protocols" :key="name">{{ name }}</option>
        </select>
        <input v-model="query" type="search" class="control" maxlength="512" autocomplete="off" spellcheck="false"
               :placeholder="t('IP, порт, Call-ID или описание')" :aria-label="t('IP, порт, Call-ID или описание')">
        <button class="action" :disabled="!query && !protocol" @click="query = protocol = ''">{{ t('Сбросить') }}</button>
        <div v-if="filtered.length" class="pager">
          <button class="action" :disabled="!page" :aria-label="t('Предыдущая страница')" @click="page--"><ChevronLeft :size="14" /></button>
          {{ offset + 1 }}–{{ offset + visible.length }} / {{ filtered.length.toLocaleString(locale) }}
          <button class="action" :disabled="offset + limit >= filtered.length" :aria-label="t('Следующая страница')" @click="page++"><ChevronRight :size="14" /></button>
        </div>
      </div>
      <div ref="list" class="vm-scroll">
        <div v-if="!visible.length" class="vm-empty">{{ t('Нет совпадений') }}</div>
        <table v-else>
          <thead>
            <tr>
              <th style="width:78px">#</th>
              <th style="width:15%">{{ t('Время') }} · {{ zoneLabel }}</th>
              <th style="width:18%">{{ t('Источник') }}</th>
              <th style="width:18%">{{ t('Назначение') }}</th>
              <th style="width:9%">{{ t('Протокол') }}</th>
              <th style="width:7%">{{ t('Байт') }}</th>
              <th>{{ t('Описание') }}</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="p in visible" :key="p.id">
              <tr class="packet" :class="{ active: selected === p.id }" @click="toggle(p.id)">
                <td class="vm-name">
                  <button :aria-expanded="selected === p.id" :aria-label="t('Пакет') + ' ' + p.id" @click.stop="toggle(p.id)">
                    <ChevronRight :size="12" />{{ p.id }}
                  </button>
                </td>
                <td :data-label="t('Время') + ' · ' + zoneLabel">{{ formatTime(p.ms) }}.{{ p.fraction.slice(0, 3) }}</td>
                <td :data-label="t('Источник')" :title="p.source">{{ p.source || '—' }}</td>
                <td :data-label="t('Назначение')" :title="p.destination">{{ p.destination || '—' }}</td>
                <td class="vm-status">{{ p.protocol }}</td>
                <td :data-label="t('Байт')">{{ p.captured }}</td>
                <td :data-label="t('Описание')" :class="sipClass(p.code ?? null)" :title="p.description">{{ p.description || '—' }}</td>
              </tr>
              <tr v-if="selected === p.id" class="details">
                <td colspan="7">
                  <div>{{ formatTime(p.ms, true) }}.{{ p.fraction }} {{ zoneLabel }} · {{ t('Захвачено / на линии, байт') }} {{ p.captured }} / {{ p.wire }}</div>
                  <div>{{ p.transport || p.protocol }} · {{ p.source || '—' }} → {{ p.destination || '—' }}</div>
                  <pre v-if="p.headers || p.description">{{ p.headers || p.description }}</pre>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
      <footer class="vm-bar">{{ t('Без сборки фрагментов и потоков TCP. RTP и RTCP определяются приблизительно.') }}</footer>
    </template>
  </main>
</template>

<style scoped>
.filename { flex:1 1 105px; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--ui-label) }
output { font-weight:600 }
select.control { width:auto; min-width:140px }
input.control { flex:1 1 210px; min-width:0; max-width:440px }
.pager { display:flex; align-items:center; gap:7px; margin-left:auto }
.vm-bar.failed { color:#a83240; background:#fff4f4 }
.packet { cursor:pointer }
.packet:hover, .details { background:var(--ui-toolbar) }
.packet.active { background:#e2effd }
.vm-name button { color:#135ca9; display:flex; align-items:center; gap:2px; min-height:20px }
.active svg { transform:rotate(90deg) }
.details td { grid-column:1/-1; white-space:normal; overflow-wrap:anywhere; line-height:1.55; padding:6px 12px }
pre { margin-top:5px; white-space:pre-wrap; font:12px/1.45 Consolas, monospace }
@container (max-width:760px) {
  .vm-name button { min-height:32px }
  .details td { padding:0 }
  .filename { order:1; flex-basis:100% }
}
@container (max-width:460px) {
  select.control { width:100% }
}
</style>
