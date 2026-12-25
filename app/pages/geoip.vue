<script setup lang="ts">
import { Search, RotateCcw } from '@lucide/vue'
import { geoQuery } from '#shared/geoLookup'
import type { CallMapData } from '#shared/callMap'

const { t } = useUiLanguage()
useHead(() => ({ title: t('Поиск GeoIP') + ' · VoIPmonitor' }))
const connection = useState<string>('connection')
const addresses = ref('')
const input = ref<HTMLTextAreaElement>()
const results = ref<HTMLElement>()
const data = shallowRef<CallMapData>()
const known = computed(() => data.value?.nodes.filter(n => n.location).length ?? 0)
const busy = ref(false)
const error = ref('')
onMounted(() => { connection.value = 'На связи' })

function clearResult() {
  data.value = undefined
  error.value = ''
}

function reset() {
  addresses.value = ''
  clearResult()
  input.value?.focus()
}

async function lookup() {
  if (busy.value) return
  const body = { addresses: addresses.value }
  if (!geoQuery.safeParse(body).success) {
    error.value = 'Укажите от 1 до 100 адресов IPv4. Допустимые порты от 1 до 65535.'
    input.value?.focus()
    return
  }
  busy.value = true
  error.value = ''
  connection.value = 'Подключение'
  try {
    data.value = await $fetch('/api/directories/geoip', { method: 'POST', body, retry: 0 })
    connection.value = 'На связи'
    results.value?.scrollTo(0, 0)
  } catch {
    data.value = undefined
    connection.value = 'Ошибка связи'
    error.value = 'Не удалось проверить адреса. Повторите поиск.'
  } finally { busy.value = false }
}
</script>

<template>
  <main class="compact-ui vm-list geoip">
    <header class="vm-bar">
      <h1>{{ t('Поиск GeoIP') }}</h1>
      <output aria-live="polite">
        <template v-if="busy">{{ t('Загрузка…') }}</template>
        <template v-else-if="data">{{ t('На карте') }} {{ known }} / {{ data.nodes.length }}</template>
      </output>
    </header>
    <form class="vm-bar" @submit.prevent="lookup">
      <label for="addresses">IPv4</label>
      <textarea id="addresses" ref="input" v-model="addresses" class="control" rows="2" autocomplete="off"
                spellcheck="false" :readonly="busy" aria-describedby="hint" placeholder="8.8.8.8, 192.0.2.1:5060"
                @input="clearResult" @keydown.enter.exact.prevent="lookup" />
      <button class="action primary" :disabled="busy || !addresses.trim()"><Search :size="14" />{{ t('Найти') }}</button>
      <button type="button" class="action" :disabled="busy || !addresses" @click="reset"><RotateCcw :size="14" />{{ t('Сбросить') }}</button>
      <span id="hint">{{ t('До 100 адресов IPv4 или IPv4:порт через пробел, запятую или с новой строки. Поиск выполняется локально.') }}</span>
    </form>
    <p v-if="error" class="vm-bar failed" role="alert">{{ t(error) }}</p>
    <div ref="results" class="vm-scroll">
      <GeoNodes :data="data" />
    </div>
  </main>
</template>

<style scoped>
label, output { font-weight:600; color:var(--ui-label) }
textarea.control { flex:1; min-width:0; height:44px; resize:vertical; max-height:25dvh; padding:4px 7px; line-height:17px }
#hint { flex-basis:100% }
.vm-bar.failed { color:#a83240; background:#fff4f4 }
.geoip :deep(.atlas:not(.empty)) { height:clamp(225px, 48dvh, 550px) }
.geoip:has(.node) :deep(.atlas:not(.empty)) { height:clamp(185px, 38dvh, 410px) }
@container (max-width:560px) {
  textarea.control { flex-basis:calc(100% - 48px) }
}
</style>
