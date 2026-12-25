<script setup lang="ts">
import type { LiveMapUpdate } from '#shared/live'
import { pointKey, type CallMapData, type GeoPlace } from '#shared/callMap'

const { t, language } = useUiLanguage()
const sensor = ref<number|null>(null)
const current = shallowRef<LiveMapUpdate>()
const connection = useState<string>('connection')
const retry = ref(false)
const source = computed(() => current.value?.status)
const state = computed(() => retry.value ? 'Переподключение' : !source.value ? 'Подключение'
  : !source.value.available ? 'Сенсор недоступен' : source.value.failed.length ? 'Часть сенсоров недоступна' : 'Сенсоры на связи')
watchEffect(() => { connection.value = state.value })
useLiveChannel('calls.map',ref(true),frame => {
  retry.value = !frame
  if (frame) current.value = frame
})

const label = (p:GeoPlace|null) => p ? p[language.value] || pointKey(p) : t('Нет координат')
const pairs = computed(() => {
  const routes = new Map<string,{key:string,from:GeoPlace|null,to:GeoPlace|null,count:number}>()
  for (const pair of current.value?.pairs ?? []) {
    if (sensor.value!==null && pair.sensor !== sensor.value) continue
    const key = [pair.from && pointKey(pair.from),pair.to && pointKey(pair.to)].join('|')
    const row = routes.get(key)
    if (row) row.count += pair.count
    else routes.set(key,{...pair,key})
  }
  return [...routes.values()].sort((a,b) => b.count-a.count || a.key.localeCompare(b.key))
})
const geometry = computed<CallMapData>(old => {
  const nodes:CallMapData['nodes'] = []
  const ids = new Map<string,number>()
  function node(place:GeoPlace|null) {
    if (!place) return null
    const key = pointKey(place)
    if (!ids.has(key)) {
      ids.set(key,nodes.length)
      nodes.push({ address:label(place), port:null, public:true, location:place })
    }
    return ids.get(key)!
  }
  const routes = [...pairs.value].sort((a,b) => a.key.localeCompare(b.key))
    .map(p => ({kind:'SIP' as const,from:node(p.from),to:node(p.to)}))
  const next = {nodes,routes,database:source.value?.database ?? null}
  return old && JSON.stringify(old) === JSON.stringify(next) ? old : next
})
</script>

<template>
  <main class="compact-ui vm-list map-only">
    <header class="vm-bar">
      <h1>{{ t('Карта активных звонков') }}</h1>
      <select v-model="sensor" class="control" :aria-label="t('Сенсор')">
        <option :value="null">{{ t('Все сенсоры') }}</option>
        <option v-if="sensor!==null && !source?.sensors.some(s => s.id === sensor)" :value="sensor">#{{ sensor }}</option>
        <option v-for="s in source?.sensors" :key="s.id" :value="s.id">{{ s.id ? '#'+s.id : '—' }} · {{ s.name }}</option>
      </select>
      <span class="vm-state" :class="{online:source?.available && !retry,offline:retry || source && !source.available}" role="status">{{ t(state) }}</span>
    </header>
    <p v-if="retry && current" class="vm-bar">{{ t('Показаны последние данные. Ждём обновления.') }}</p>
    <p v-if="source?.failed.length" class="vm-bar">{{ t('Недоступные сенсоры') }} · {{ source.failed.join(', ') }}</p>
    <p v-if="source?.limited.length" class="vm-bar">{{ t('Сенсор вернул часть звонков') }} · {{ source.limited.join(', ') }}</p>
    <div v-if="source?.available" class="vm-scroll">
      <GeoSurface v-if="geometry.nodes.length" class="atlas" :data="geometry" />
      <p class="vm-bar">
        {{ source.database ? t('GeoIP даёт примерное местоположение узла.') : t('База GeoIP недоступна') }}
        <a v-if="source.database" href="https://db-ip.com/" target="_blank" rel="noopener noreferrer">IP Geolocation by DB-IP · {{ source.database }}</a>
      </p>
      <table v-if="pairs.length">
        <thead><tr><th>{{ t('Откуда · A') }}</th><th>{{ t('Куда · B') }}</th><th>{{ t('Звонки') }}</th></tr></thead>
        <tbody>
          <tr v-for="p in pairs" :key="p.key">
            <td>{{ label(p.from) }}</td><td>{{ label(p.to) }}</td><td>{{ p.count }}</td>
          </tr>
        </tbody>
      </table>
      <div v-else class="vm-empty">{{ t('Нет активных звонков') }}</div>
    </div>
  </main>
</template>

<style scoped>
.map-only select { max-width:min(100%,240px) }
.atlas { height:clamp(220px,52vh,660px) }
.map-only table { display:table; width:100% }
.map-only tbody { display:table-row-group }
.map-only thead { position:sticky; width:auto; height:auto; clip-path:none }
.map-only tbody tr { display:table-row }
.map-only td { padding:3px 6px; border-bottom:1px solid var(--ui-line); white-space:normal; overflow-wrap:anywhere }
th:last-child, td:last-child { width:76px; text-align:right; font-variant-numeric:tabular-nums }
</style>
