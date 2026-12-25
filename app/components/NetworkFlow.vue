<script setup lang="ts">
import { endpointLabel, type NetworkLink, type NetworkMap } from '#shared/networkMap'

const props = defineProps<{ data: NetworkMap, rows: NetworkLink[], totals: { from: Map<number, number>, to: Map<number, number> }, active?: NetworkLink }>()
const emit = defineEmits<{ select: [id: number], highlight: [row?: NetworkLink] }>()
const { t, locale } = useUiLanguage()
const format = computed(() => new Intl.NumberFormat(locale.value))
const volume = (link: NetworkLink) => link.kind === 'SIP' ? link.calls : link.received
const peak = computed(() => Math.max(1, ...props.rows.map(volume)))
const source = computed(() => [...new Set(props.rows.map(row => row.from))])
const destination = computed(() => {
  // Put peers of the same source next to each other to reduce crossed paths.
  const rank = new Map<number, number[]>()
  for (const row of props.rows) {
    const peers = rank.get(row.to) ?? []
    peers.push(source.value.indexOf(row.from))
    rank.set(row.to, peers)
  }
  const mean = (id: number) => rank.get(id)!.reduce((sum, n) => sum + n, 0) / rank.get(id)!.length
  return [...rank.keys()].sort((a,b) => mean(a) - mean(b))
})
const height = computed(() => Math.max(3, source.value.length, destination.value.length) * 40)
function y(ids: number[], id: number) {
  return (ids.indexOf(id) + 0.5) * height.value / ids.length
}
const columns = computed(() => [source.value, destination.value].map((ids, index) => ids.map(id => {
  const node = props.data.nodes[id]!
  return { id, node, label: endpointLabel(node), position: y(ids, id) * 100 / height.value + '%',
    total: (index ? props.totals.to : props.totals.from).get(id) ?? 0 }
})))
function path(row: NetworkLink) {
  const a = y(source.value, row.from), b = y(destination.value, row.to)
  const peers = props.rows.filter(other => other.from === row.from && other.to === row.to)
  const offset = (peers.indexOf(row) - (peers.length - 1) / 2) * 14
  return 'M0 ' + a + ' C185 ' + (a + offset) + ' 215 ' + (b + offset) + ' 400 ' + b
}
function hint(row: NetworkLink) {
  const label = (id: number) => endpointLabel(props.data.nodes[id]!)
  return label(row.from) + ' → ' + label(row.to) + ' · ' + format.value.format(volume(row)) +
    ' ' + (row.kind === 'SIP' ? 'CDR' : t('Принято RTP'))
}
</script>

<template>
  <div class="flow" :class="{ media: rows[0]?.kind === 'RTP' }" :style="{ height: height + 'px' }">
    <div v-for="(entries, index) in columns" :key="index" class="ends" :class="{ right: index }">
      <button v-for="item of entries" :key="item.id" class="node" :style="{ top: item.position, '--alias': item.node.color }"
        :class="{ linked: active && item.id === (index ? active.to : active.from) }"
        :title="[item.node.name, item.label, format.format(item.total)].filter(Boolean).join(' · ')"
        @click="emit('select', item.id)">
        <span class="identity"><b v-if="item.node.name">{{ item.node.name }}</b><span>{{ item.label }}</span></span>
        <span class="count">{{ format.format(item.total) }}</span>
      </button>
    </div>
    <svg :viewBox="'0 0 400 ' + height" preserveAspectRatio="none" aria-hidden="true">
      <g v-for="(row, index) in rows" :key="index" :class="{ active: row === active, dim: active && row !== active }"
        @mouseenter="emit('highlight', row)" @mouseleave="emit('highlight')">
        <path :d="path(row)" :stroke-width="1.5 + 7 * Math.sqrt(volume(row) / peak)" />
        <path :d="path(row)" class="hit"><title>{{ hint(row) }}</title></path>
      </g>
    </svg>
  </div>
</template>

<style scoped>
.flow { display: grid; grid-template-columns: 29% 42% 29%; margin: 4px 10px 6px; --link: #3272bc }
.media { --link: #078169 }
.ends { position: relative; min-width: 0 }
.right { grid-column: 3 }
svg { grid-column: 2; grid-row: 1; width: 100%; height: 100%; min-width: 0; min-height: 0; overflow: hidden }
path { stroke: var(--link); fill: none; opacity: .63; vector-effect: non-scaling-stroke }
.hit { stroke: transparent; stroke-width: 13; pointer-events: stroke }
.active path { opacity: 1 }
.dim path { opacity: .14 }
.node { position: absolute; width: 100%; height: 36px; transform: translateY(-50%); display: flex; align-items: center;
  justify-content: space-between; gap: 5px; background: #f7faff; padding: 1px 9px; border: 1px solid #ccd9e9;
  border-left: 3px solid var(--alias, var(--link)); border-radius: 3px; text-align: left; color: #233d60 }
.right .node { padding-left: 13px }
.right .node::before { content: ''; position: absolute; left: -3px; border-block: 5px solid transparent; border-left: 8px solid var(--link) }
.node:hover, .node.linked { background: #e6f1ff; border-color: var(--link) }
.identity { min-width: 0; line-height: 15px }
.identity > * { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
.count { font-weight: 600; color: var(--link) }
@container (max-width: 810px) {
  .flow { grid-template-columns: 35% 30% 35%; margin-inline: 5px }
  .count { display: none }
}
@container (max-width: 530px) {
  .flow { grid-template-columns: 42% 16% 42%; font-size: 11px }
  .node { padding-inline: 4px }
  .right .node { padding-left: 8px }
}
</style>
