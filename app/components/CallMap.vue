<script setup lang="ts">
import { RefreshCw } from '@lucide/vue'
import { type CallMapData, type MapNode } from '#shared/callMap'

const props = defineProps<{ id: string, date: string }>()
const { t } = useUiLanguage()
const { can, identity } = useAccess()
const { data, status, refresh, clear } = useFetch<CallMapData>(`/api/calls/${props.id}/map`, {
  query: { date: props.date }, retry: 0,
})
onBeforeUnmount(() => clear())
const known = computed(() => data.value?.nodes.filter(n => n.location).length ?? 0)
const address = (node: MapNode) => node.address + (node.port ? ':' + node.port : '')
function label(index: number | null) {
  const node = index == null ? null : data.value?.nodes[index]
  return node ? node.name ? node.name + ' · ' + address(node) : address(node) : '—'
}
</script>

<template>
  <section class="call-map">
    <div class="map-bar">
      <strong>{{ t('На карте') }} {{ known }} / {{ data?.nodes.length ?? 0 }}</strong>
      <span class="sip">SIP</span><span class="rtp">RTP</span>
      <button class="action" :disabled="status === 'pending'" :aria-label="t('Обновить')" :title="t('Обновить')" @click="refresh()">
        <RefreshCw :size="13" :class="{ 'animate-spin': status === 'pending' }" />
      </button>
    </div>
    <p v-if="status === 'error'" class="failed" role="alert">{{ t('Не удалось получить узлы звонка.') }}</p>
    <p v-else-if="!data" role="status">{{ t('Загрузка…') }}</p>
    <template v-else>
      <p v-if="identity?.numberMask" class="notice">{{ t('При маскировании номеров алиасы и заданные вручную координаты скрыты.') }}</p>
      <p v-else-if="can('aliases') && known < data.nodes.length" class="notice">
        {{ t('Для узлов без координат откройте «Алиасы IP», укажите точку и обновите карту.') }}
      </p>
      <GeoNodes :data="data" />
      <h3>{{ t('Направления трафика') }}</h3>
      <div v-for="(row, i) of data.routes" :key="i" class="route">
        <strong :class="row.kind.toLowerCase()">{{ row.kind === 'proxy' ? t('Прокси') : row.kind }}</strong>
        <span>{{ label(row.from) }}</span>
        <template v-if="row.kind !== 'proxy'"><span>→</span><span>{{ label(row.to) }}</span></template>
      </div>
      <p>{{ t('Линии соединяют стороны обмена. Порядок прохождения через прокси неизвестен.') }}</p>
    </template>
  </section>
</template>

<style scoped>
.call-map { font-size:12px; color:var(--ui-label); overflow-wrap:anywhere; font-variant-numeric:tabular-nums }
.map-bar { display:flex; flex-wrap:wrap; gap:5px 9px; align-items:center }
.map-bar, .call-map p, h3 { padding:5px 9px; border-bottom:1px solid var(--ui-line) }
.map-bar { background:var(--ui-toolbar); gap:6px 15px }
.map-bar button { margin-left:auto }
.map-bar span::before { content:''; display:inline-block; width:22px; border-top:3px solid; margin:0 6px 3px 0 }
.map-bar .rtp::before { border-top-style:dashed }
.sip { color:#175ac5 }
.rtp { color:#007960 }
.notice { color:#82500e; background:#fff8e6 }
h3 { background:var(--ui-heading); font-weight:600 }
.route { display:grid; align-items:center; gap:4px 8px; padding:2px 9px; border-bottom:1px solid var(--ui-line) }
.route { grid-template-columns:62px 1fr 18px 1fr; min-height:25px }
@container call-window (max-width: 720px) {
  .route { grid-template-columns:52px 1fr 12px 1fr; padding:4px 5px }
  .map-bar { gap:6px }
}
</style>
