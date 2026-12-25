<script setup lang="ts">
import { LocateFixed, MapPin } from '@lucide/vue'
import { pointKey, type CallMapData, type MapNode } from '#shared/callMap'
import type { Coordinates } from '#shared/ipAliases'

const props = defineProps<{ data?: CallMapData }>()
const { t, language } = useUiLanguage()
const { can } = useAccess()
const panel = ref<HTMLElement>()
const surface = ref<{ focus: (point: Coordinates) => void, fit: () => void }>()
function focus(point: Coordinates) {
  surface.value?.focus(point)
  panel.value?.scrollIntoView({ block: 'start' })
}
watch(() => props.data, () => surface.value?.fit(), { flush: 'post' })
const points = computed(() => [...new Set((props.data?.nodes ?? []).flatMap(n => n.location ? [pointKey(n.location)] : []))])
const address = (node: MapNode) => node.address + (node.port ? ':' + node.port : '')
function place(n: MapNode) {
  if (n.via) return t('Алиасы IP') + ' · ' + n.via
  if (n.city) return [n.city[language.value], '≈ GeoIP'].filter(Boolean).join(' · ')
  if (!n.public) return t('Непубличный IP')
  return props.data?.database ? t('Нет координат') : t('База GeoIP недоступна')
}
</script>

<template>
  <div ref="panel" class="geo-nodes">
    <GeoSurface ref="surface" class="atlas" :class="{ empty: data && !points.length }" :data="data" />
    <template v-if="data">
      <div class="sources">
        <span>{{ t('GeoIP даёт примерное местоположение узла.') }}</span>
        <span><a href="https://db-ip.com/" target="_blank" rel="noopener noreferrer">IP Geolocation by DB-IP</a> · {{ data.database || t('Нет данных') }}</span>
      </div>
      <h3>{{ t('Узлы') }}</h3>
      <p v-if="!data.nodes.length">{{ t('Нет данных') }}</p>
      <div v-for="node in data.nodes" :key="address(node)" class="node">
        <button v-if="node.location" class="pin" :title="t('Показать на карте')" :aria-label="t('Показать на карте') + ' · ' + address(node)"
                @click="focus(node.location)">
          <LocateFixed :size="13" />{{ points.indexOf(pointKey(node.location)) + 1 }}
        </button>
        <span v-else class="absent">—</span>
        <div class="endpoint">
          <strong v-if="node.name"><i :style="{ background: node.color }" />{{ node.name }}</strong>
          <span>{{ address(node) }}</span>
        </div>
        <span class="place">{{ place(node) }}</span>
        <span class="coords">{{ node.location ? node.location.latitude + ', ' + node.location.longitude : '—' }}</span>
        <NuxtLink v-if="can('aliases')" class="edit" :to="{ path:'/aliases', hash:'#ip-' + address(node) }" target="_blank"
                  :title="t('Алиасы IP')" :aria-label="t('Алиасы IP') + ' · ' + address(node)">
          <MapPin :size="13" />{{ t('Алиасы IP') }}
        </NuxtLink>
      </div>
    </template>
  </div>
</template>

<style scoped>
.geo-nodes { container-type:inline-size; font-size:12px; color:var(--ui-label); overflow-wrap:anywhere; font-variant-numeric:tabular-nums }
.sources, .endpoint, .edit, .pin { display:flex; flex-wrap:wrap; gap:5px 9px; align-items:center }
.sources, p, h3 { padding:5px 9px; border-bottom:1px solid var(--ui-line) }
.atlas { height:clamp(235px, 38dvh, 410px) }
.atlas.empty { height:clamp(165px, 28dvh, 260px) }
.sources { justify-content:space-between; color:var(--ui-muted); font-size:11px }
.sources a, .pin, .edit { color:#1551ac }
.sources a:hover, .edit:hover { text-decoration:underline }
.pin, .edit { justify-content:center; gap:3px; min-height:26px }
.pin:hover { background:#e7f1ff }
.absent { text-align:center; color:var(--ui-muted) }
h3 { background:var(--ui-heading); font-weight:600 }
.node { display:grid; align-items:center; gap:4px 8px; padding:2px 9px; border-bottom:1px solid var(--ui-line) }
.node { grid-template-columns:36px minmax(155px, 1.4fr) 1fr 1fr auto }
.endpoint span { white-space:nowrap }
.endpoint i { display:inline-block; margin-right:5px; width:8px; height:8px; border-radius:2px }
@container (max-width: 720px) {
  .node { grid-template-columns:32px minmax(0, 1fr) auto; padding:5px }
  .place, .coords { grid-column:2 / -1; color:var(--ui-muted) }
  .edit { grid-area:1 / 3; min-height:34px }
  .pin { min-height:34px }
}
</style>
