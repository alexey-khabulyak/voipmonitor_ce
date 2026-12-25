<script setup lang="ts">
import { LocateFixed, MapPin, RefreshCw } from '@lucide/vue'
import type { LiveCall } from '#shared/live'
import type { Coordinates, IpAlias } from '#shared/ipAliases'
import { pointKey, type CallMapData } from '#shared/callMap'
import { liveRoutes, type LiveSelection } from '~/utils/liveDistribution'

const props = defineProps<{ rows: LiveCall[], aliases: IpAlias[], database?: string, status:string }>()
const emit = defineEmits<{ select: [filters:LiveSelection], refresh: [] }>()
const { t, language } = useUiLanguage()
const { can, identity } = useAccess()
const surface = ref<{ focus: (point: Coordinates) => void }>()
const atlas = ref<HTMLElement>()
function focus(point: Coordinates) {
  surface.value?.focus(point)
  atlas.value?.scrollIntoView({ block:'nearest' })
}
const summary = computed(() => liveRoutes(props.rows,props.aliases,props.database))
// Do not reset the user's zoom or open tooltip on count-only updates.
const geometry = computed<CallMapData>(old => {
  const next = summary.value.data
  return old && JSON.stringify(old) === JSON.stringify(next) ? old : next
})
const nodes = computed(() => geometry.value.nodes)
const known = computed(() => nodes.value.filter(n => n.location).length)
const pins = computed(() => new Map([...new Set(nodes.value.flatMap(n =>
  n.location ? [pointKey(n.location)] : []))].map((key,i) => [key,i+1])))
</script>

<template>
  <div class="live-map">
    <div class="info">
      <strong>{{ t('На карте') }} {{ known }} / {{ nodes.length }}</strong>
      <span v-if="status === 'error'" class="failed" role="alert">{{ t('Не удалось загрузить алиасы IP.') }}</span>
      <span v-else-if="can('aliases') && known < nodes.length">{{ t('Для узлов без координат откройте «Алиасы IP», укажите точку и обновите карту.') }}</span>
      <button v-if="!identity?.restricted" class="action" :disabled="status === 'pending'" :aria-label="t('Обновить алиасы IP')" :title="t('Обновить алиасы IP')" @click="emit('refresh')">
        <RefreshCw :size="13" :class="{ 'animate-spin':status === 'pending' }" />
      </button>
    </div>
    <div v-if="known" ref="atlas"><GeoSurface ref="surface" class="atlas" :data="geometry" /></div>
    <div class="sources">
      <span>{{ database ? t('GeoIP даёт примерное местоположение узла.') : t('База GeoIP недоступна') }}</span>
      <span v-if="database"><a href="https://db-ip.com/" target="_blank" rel="noopener noreferrer">IP Geolocation by DB-IP</a> · {{ database }}</span>
    </div>
    <div class="groups">
      <section>
        <h2 class="route"><span>{{ t('IP A') }}</span><span>→</span><span>{{ t('IP B') }}</span><span>{{ t('Звонки') }}</span></h2>
        <button v-for="{source,destination,count} in summary.pairs" :key="source+'>'+destination"
                class="route" :disabled="!source || !destination"
                :title="source && destination ? t('Показать звонки ·') + ' ' + source + ' → ' + destination : undefined"
                @click="emit('select',{ source,destination })">
          <HostAddress :address="source" stacked compact /><span>→</span>
          <HostAddress :address="destination" stacked compact /><strong>{{ count }}</strong>
        </button>
      </section>
      <section>
        <h2>{{ t('Узлы') }}</h2>
        <div v-for="node in nodes" :key="node.address" class="node">
          <button v-if="node.location" class="locate" :title="t('Показать на карте')"
                  :aria-label="t('Показать на карте') + ' · ' + node.address" @click="focus(node.location)">
            <LocateFixed :size="13" />{{ pins.get(pointKey(node.location)) }}
          </button>
          <span v-else>—</span>
          <HostAddress :address="node.address" stacked />
          <span class="place">{{ node.via ? t('Алиасы IP') + ' · ' + node.via : node.city ? node.city[language] + ' ≈ GeoIP' : t('Нет координат') }}</span>
          <NuxtLink v-if="can('aliases')" :to="{path:'/aliases',hash:'#ip-' + node.address}" target="_blank" :title="t('Алиасы IP')" :aria-label="t('Алиасы IP') + ' · ' + node.address">
            <MapPin :size="14" />
          </NuxtLink>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.live-map { color:var(--ui-label) }
.info, .sources { display:flex; flex-wrap:wrap; align-items:center; gap:4px 12px; padding:4px 9px; border-bottom:1px solid var(--ui-line) }
.info span { color:#82500e; flex:1 1 270px }
.info button { margin-left:auto }
.atlas { height:clamp(215px,41dvh,460px) }
.sources { justify-content:space-between; color:var(--ui-muted); font-size:11px }
.groups { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); align-items:start }
section + section { border-left:1px solid var(--ui-line) }
.route, .node, h2 { display:grid; align-items:center; gap:5px; width:100%; min-height:28px; padding:3px 9px;
  border-bottom:1px solid var(--ui-line); text-align:left }
h2 { position:sticky; top:0; z-index:1; font-weight:600; background:var(--ui-heading) }
.route { grid-template-columns:minmax(0,1fr) 14px minmax(0,1fr) 52px }
.route > :last-child { text-align:right }
.node { grid-template-columns:40px minmax(0,1fr) minmax(0,1fr) 28px }
.node > :first-child { text-align:center }
.place { color:var(--ui-muted); overflow-wrap:anywhere }
.locate, .node a { display:flex; align-items:center; justify-content:center; gap:3px; min-height:25px }
a, button:not(:disabled) { color:#1551ac }
button:disabled { color:var(--ui-muted); opacity:1 }
button:not(:disabled):hover, a:hover { background:#edf5ff }
@container (max-width:780px) {
  .groups { grid-template-columns:minmax(0,1fr) }
  section + section { border-left:none }
  .node { grid-template-columns:38px minmax(0,1fr) 34px }
  .node a { grid-area:1 / 3 / 3 / 4 }
  .place { grid-column:2 }
  .route { grid-template-columns:minmax(0,1fr) 12px minmax(0,1fr) 50px; padding-inline:6px; gap:3px }
  button.route, .locate, .node a { min-height:35px }
  .info span { order:1; flex-basis:100% }
}
</style>
