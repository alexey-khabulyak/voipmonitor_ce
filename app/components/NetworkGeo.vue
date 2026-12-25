<script setup lang="ts">
import { LocateFixed, MapPin } from '@lucide/vue'
import { pointKey, type CallMapData, type MapNode } from '#shared/callMap'
import { endpointLabel } from '#shared/networkMap'
import type { Coordinates } from '#shared/ipAliases'

const props = defineProps<{ data: CallMapData }>()
const { can } = useAccess()
const { t, language } = useUiLanguage()
const surface = ref<{ focus: (point: Coordinates) => void }>()
const points = computed(() => [...new Set(props.data.nodes.flatMap(n => n.location ? [pointKey(n.location)] : []))])
function place(node: MapNode) {
  if (node.via) return t('Алиасы IP') + ' · ' + node.via
  if (node.city) return [node.city[language.value], '≈ GeoIP'].filter(Boolean).join(' · ')
  if (!node.public) return t('Непубличный IP')
  return props.data.database ? t('Нет координат') : t('База GeoIP недоступна')
}
</script>

<template>
  <div class="geography">
    <GeoSurface v-if="points.length" ref="surface" class="atlas" :data="data" />
    <p v-else-if="can('aliases')" class="notice">{{ t('Для узлов без координат откройте «Алиасы IP», укажите точку и обновите карту.') }}</p>
    <p v-else class="notice">{{ t('Нет координат') }}</p>
    <div class="locations">
      <div v-for="node of data.nodes" :key="endpointLabel(node)" class="location">
        <button v-if="node.location" :aria-label="t('Показать на карте') + ' · ' + endpointLabel(node)" @click="surface?.focus(node.location)">
          <LocateFixed :size="13" /> {{ points.indexOf(pointKey(node.location)) + 1 }}
        </button>
        <span v-else>—</span>
        <div>
          <b v-if="node.name">{{ node.name }} · </b>{{ endpointLabel(node) }}
          <small>{{ place(node) }}</small>
        </div>
        <NuxtLink v-if="can('aliases')" :to="{ path:'/aliases', hash:'#ip-' + endpointLabel(node) }" target="_blank"
          :aria-label="t('Алиасы IP') + ' · ' + endpointLabel(node)" :title="t('Алиасы IP')"><MapPin :size="15" /></NuxtLink>
      </div>
    </div>
  </div>
  <div class="credit">{{ t('GeoIP даёт примерное местоположение узла.') }}
    <a href="https://db-ip.com/" target="_blank" rel="noopener noreferrer">IP Geolocation by DB-IP</a> · {{ data.database || t('Нет данных') }}
  </div>
</template>

<style scoped>
.geography { display: grid; grid-template-columns: minmax(0, 1fr) 34%; border-bottom: 1px solid var(--ui-line) }
.atlas, .locations { height: 280px }
.locations { overflow: auto }
.location { display: grid; align-items: center; grid-template-columns: 38px minmax(0,1fr) 26px; padding: 4px; border-bottom: 1px solid var(--ui-line); overflow-wrap: anywhere }
button, .location a { display: flex; align-items: center; justify-content: center; min-height: 29px; gap: 3px }
button, a { color: #155ba8 }
small { display: block; font-size: 11px; color: var(--ui-muted) }
.notice { padding: 10px; align-self: center; text-align: center; color: #82500e }
.credit { padding: 4px 9px; color: var(--ui-muted); font-size: 11px }
@container (max-width: 810px) {
  .geography { grid-template-columns: minmax(0,1fr) }
  .locations { height: auto; max-height: 164px }
  .atlas { height: 220px }
}
</style>
