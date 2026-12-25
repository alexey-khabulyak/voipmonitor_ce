<script setup lang="ts">
import * as L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { feature } from 'topojson-client'
import type { GeometryCollection, Topology } from 'topojson-specification'
import atlasUrl from 'world-atlas/countries-50m.json?url'
import { atlasPolygons, atlasRoute } from '#shared/atlas'
import { Minus, Plus, Scan } from '@lucide/vue'
import { pointKey, type CallMapData, type MapNode } from '#shared/callMap'
import type { Coordinates } from '#shared/ipAliases'

const props = defineProps<{ data?: CallMapData, picking?: boolean, selection?: Coordinates }>()
const emit = defineEmits<{ pick: [value: Coordinates] }>()
const { t, language } = useUiLanguage()
const element = ref<HTMLElement>()
const failed = ref(false)
const points = computed(() => {
  const values = new Map<string, Coordinates>()
  for (const n of props.data?.nodes ?? []) if (n.location) values.set(pointKey(n.location), n.location)
  if (props.selection) values.set(pointKey(props.selection), props.selection)
  return [...values.values()]
})
const ll = (p: Coordinates) => L.latLng(p.latitude, p.longitude)
const layers = L.layerGroup()
const labels = L.layerGroup()
let map: L.Map | undefined
let observer: ResizeObserver | undefined
let cities: [number, number, number, string, string][] = []
let auto = true
const controller = new AbortController()

function fit() {
  if (!map) return
  const positions = points.value.map(ll)
  const bounds = positions.length ? L.latLngBounds(positions) : L.latLngBounds([[-58,-172],[80,172]])
  map.fitBounds(bounds, { padding: positions.length ? [36,36] : [2,2], maxZoom: 5, animate: false })
  auto = true
}
function focus(point: Coordinates) {
  if (!map) return
  auto = false
  map.setView(ll(point), Math.max(5, map.getZoom()), { animate:false })
}
defineExpose({ fit, focus })

function cityLabels() {
  labels.clearLayers()
  if (!map || !cities.length) return
  const visible = map.getBounds()
  const occupied = points.value.map(p => map!.latLngToContainerPoint(ll(p)))
  const rank = Math.max(1, Math.floor(2 + map.getZoom() * 1.6))
  for (const [lat, lon, level, en, ru] of cities) {
    if (level > rank) break
    const location = L.latLng(lat, lon)
    if (!visible.contains(location)) continue
    const pos = map.latLngToContainerPoint(location)
    if (occupied.some(p => Math.abs(p.x - pos.x) < 92 && Math.abs(p.y - pos.y) < 24)) continue
    occupied.push(pos)
    const span = document.createElement('span')
    span.textContent = language.value === 'ru' ? ru : en
    L.marker(location, { interactive:false, keyboard:false, zIndexOffset:-1500,
      icon: L.divIcon({ className:'geo-city', html:span, iconSize:[92,18], iconAnchor:[46,9] }) }).addTo(labels)
  }
}

function positionTip(tip: L.Tooltip) {
  const box = tip.getElement()
  const at = tip.getLatLng()
  if (!map || !box || !at) return
  const { x, y } = map.latLngToContainerPoint(at)
  const margin = Math.ceil(box.offsetWidth / 2) + 8
  const shift = Math.max(margin, Math.min(x, map.getSize().x - margin)) - x
  const below = y < box.offsetHeight + 20 || (x - margin < 42 && y < 110)
  tip.options.direction = below ? 'bottom' : 'top'
  tip.options.offset = L.point(shift, below ? 11 : -11)
  box.style.setProperty('--tip-shift', shift + 'px')
  tip.update()
}

function draw() {
  layers.clearLayers()
  const data = props.data
  const rendered = new Set<string>()
  const lines = new Set<string>()
  for (const route of data?.routes ?? []) {
    if (!data || route.from == null || route.to == null) continue
    const a = data.nodes[route.from]?.location
    const b = data.nodes[route.to]?.location
    if (!a || !b || pointKey(a) === pointKey(b)) continue
    const id = route.kind + pointKey(a) + '>' + pointKey(b)
    if (rendered.has(id)) continue
    rendered.add(id)
    const sip = route.kind === 'SIP'
    const color = sip ? '#175ac5' : '#007960'
    const line = route.kind + [pointKey(a), pointKey(b)].sort().join('|')
    const { segments,arrow,angle } = atlasRoute(a,b,sip ? 0.56 : 0.72)
    if (!lines.has(line)) {
      lines.add(line)
      L.polyline(segments, { color, weight: sip ? 4 : 2.5, dashArray: sip ? undefined : '6 5',
        opacity: 0.9, interactive:false }).addTo(layers)
    }
    const head = document.createElement('span')
    head.style.transform = 'rotate(' + angle + 'rad)'
    head.style.borderLeftColor = color
    L.marker(arrow, { interactive:false, keyboard:false,
      zIndexOffset:500, icon:L.divIcon({ className:'geo-arrow', html:head, iconSize:[14,14] }) }).addTo(layers)
  }
  const groups = new Map<string, MapNode[]>()
  for (const node of data?.nodes ?? []) {
    if (!node.location) continue
    const key = pointKey(node.location)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(node)
  }
  points.value.forEach((point,i) => {
    const group = groups.get(pointKey(point)) ?? []
    const pin = document.createElement('span')
    pin.textContent = props.picking ? '•' : String(i + 1)
    if (group[0]?.color) pin.style.background = group[0].color
    const tooltip = document.createElement('div')
    for (const n of group) {
      const entry = document.createElement('span')
      if (n.name) {
        const name = document.createElement('b')
        name.textContent = n.name
        entry.append(name, ' · ')
      }
      entry.append(n.address + (n.port ? ':' + n.port : ''))
      tooltip.append(entry)
    }
    if (!group.length) tooltip.textContent = pointKey(point)
    const marker = L.marker(ll(point), { zIndexOffset:1500,
      icon:L.divIcon({ className:'geo-pin', html:pin, iconSize:[24,24] }) }).addTo(layers)
    marker.getElement()?.setAttribute('aria-label', Array.from(tooltip.children, el => el.textContent).join(', ') || pointKey(point))
    marker.bindTooltip(tooltip, { className:'geo-tip', opacity:1 })
    marker.on('tooltipopen', e => positionTip(e.tooltip))
  })
  cityLabels()
}
watch(language, cityLabels)
watch(points, () => { draw(); if (!props.picking && auto) fit() })
onMounted(async () => {
  if (!element.value) return
  map = L.map(element.value, {
    crs:L.CRS.EPSG4326, attributionControl:false, zoomControl:false, zoomSnap:0.25, minZoom:-1.5, maxZoom:13,
    maxBounds:[[-90,-180],[90,180]], preferCanvas:true, doubleClickZoom:!props.picking,
  })
  map.on('dragstart zoomstart', () => { auto = false })
  map.on('moveend', cityLabels)
  map.on('click', (e: L.LeafletMouseEvent) => {
    if (!props.picking || Math.abs(e.latlng.lat) > 90 || Math.abs(e.latlng.lng) > 180) return
    auto = false
    emit('pick', { latitude:+e.latlng.lat.toFixed(6), longitude:+e.latlng.lng.toFixed(6) })
  })
  fit()
  layers.addTo(map)
  labels.addTo(map)
  draw()
  observer = new ResizeObserver(() => {
    if (!map) return
    map.invalidateSize({ animate:false })
    if (auto) fit()
  })
  observer.observe(element.value)
  try {
    const { signal } = controller
    const [atlas, places] = await Promise.all([
      $fetch<Topology<{ countries: GeometryCollection }>>(atlasUrl, { signal, retry:0 }),
      $fetch<typeof cities>('/maps/cities.json', { signal, retry:0 }),
    ])
    if (!map || signal.aborted) return
    cities = places
    const countries = feature(atlas, atlas.objects.countries)
    for (const { geometry } of countries.features) {
      if (geometry.type === 'MultiPolygon') geometry.coordinates = geometry.coordinates.flatMap(atlasPolygons)
    }
    L.geoJSON(countries, { interactive:false, style: {
      stroke:true, color:'#a2b9af', weight:0.65, fillColor:'#f6f7ed', fillOpacity:1,
    } }).addTo(map).bringToBack()
    cityLabels()
  } catch { if (!controller.signal.aborted) failed.value = true }
})
onBeforeUnmount(() => {
  controller.abort()
  observer?.disconnect()
  map?.remove()
  map = undefined
})
</script>

<template>
  <div class="geo-surface" :class="{ picking }">
    <div ref="element" class="world" role="region" :aria-label="t('Карта узлов')" />
    <div class="zoom">
      <button type="button" :title="t('Приблизить')" :aria-label="t('Приблизить')" @click="map?.zoomIn()"><Plus :size="15" /></button>
      <button type="button" :title="t('Отдалить')" :aria-label="t('Отдалить')" @click="map?.zoomOut()"><Minus :size="15" /></button>
      <button type="button" :title="t('Показать все узлы')" :aria-label="t('Показать все узлы')" @click="fit"><Scan :size="15" /></button>
    </div>
    <div v-if="failed" class="error" role="alert">{{ t('Не удалось загрузить карту мира.') }}</div>
    <div class="credits">Leaflet · Natural Earth</div>
  </div>
</template>

<style scoped>
.geo-surface { position: relative; isolation:isolate; overflow:hidden; background:#deeff9 }
.world { height:100%; width:100%; background:#deeff9; z-index:0; font-family:inherit; container-type:inline-size }
.picking .world { cursor:crosshair }
.zoom { position:absolute; left:7px; top:7px; display:grid; border:1px solid #afc0d0; border-radius:4px; background:white }
.zoom button { display:grid; place-items:center; width:27px; height:27px; color:#274560 }
.zoom button + button { border-top:1px solid var(--ui-line) }
.zoom button:hover { background:#e7f1ff }
.credits, .error { position:absolute; background:#ffffffdb; padding:2px 6px; font-size:10px; color:#486075 }
.credits { right:0; bottom:0; pointer-events:none }
.error { top:6px; left:46px; color:#9b3044; font-size:12px }
.world :deep(.geo-pin span) { display:grid; place-items:center; width:24px; height:24px; border-radius:50%; border:2px solid white;
  font-weight:700; font-size:12px; color:white; background:#214467; text-shadow:0 1px 3px #000; box-shadow:0 1px 4px #173a5690 }
.world :deep(.geo-arrow span) { display:block; width:0; height:0; border:7px solid transparent; border-left-width:14px; border-right:0; filter:drop-shadow(0 0 1px white) }
.world :deep(.geo-city) { text-align:center; font-size:11px; color:#516779; white-space:nowrap; text-shadow:0 0 3px white,0 0 3px white; pointer-events:none }
.world :deep(.geo-tip) { width:max-content; max-width:min(480px, 100cqw - 16px); box-sizing:border-box; white-space:nowrap; font-size:12px }
.world :deep(.geo-tip::before) { left:calc(50% - var(--tip-shift, 0px)) }
.world :deep(.geo-tip > div) { display:flex; flex-wrap:wrap; gap:3px 16px }
.world :deep(.geo-tip span) { display:flex; align-items:baseline; gap:4px; max-width:100% }
.world :deep(.geo-tip b) { overflow:hidden; text-overflow:ellipsis; font-weight:600 }
@media(max-width:690px){ .zoom button { width:32px; height:32px } }
</style>
