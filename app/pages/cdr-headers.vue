<script setup lang="ts">
import { RefreshCw, Search } from '@lucide/vue'
import { defaultQuery, viewFragment } from '#shared/cdrLinks'

const { t } = useUiLanguage()
useHead(() => ({ title:t('Заголовки CDR') + ' · VoIPmonitor' }))
const connection = useState<string>('connection')
const fixed = useCdrHeaders()
const busy = ref(false)
const search = (header:string) => '/calls' + viewFragment({ ...defaultQuery, headerRule:header + ':%' },[])
async function load() {
  busy.value = true
  connection.value = 'Подключение'
  try {
    await fixed.load()
    connection.value = fixed.failed.value ? 'Ошибка связи' : 'На связи'
  } catch {
    connection.value = 'Ошибка связи'
  } finally { busy.value = false }
}
onMounted(load)
</script>

<template>
  <main class="compact-ui vm-list">
    <header class="vm-bar">
      <h1>{{ t('Заголовки CDR') }}</h1>
      <button class="action push" :disabled="busy" @click="load"><RefreshCw :size="14" />{{ t('Обновить') }}</button>
    </header>
    <div class="vm-bar">
      <b>{{ t('Поиск в CDR за 24 часа') }}</b>
      <span v-if="fixed.failed.value" class="failed">{{ t('Не удалось загрузить заголовки CDR.') }}</span>
      <span v-else-if="!busy && !fixed.names.value.length">{{ t('Нет доступных заголовков CDR.') }}</span>
      <NuxtLink v-for="name in fixed.names.value" :key="name" class="action" :to="search(name)">
        <Search :size="13" />{{ name }}
      </NuxtLink>
    </div>
  </main>
</template>
