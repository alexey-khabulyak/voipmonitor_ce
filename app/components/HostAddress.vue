<script setup lang="ts">
import type { HostLabel } from '#shared/ipAliases'
const props = defineProps<{
  resolved?: HostLabel
  address: string | null, port?: number | null, showPort?: boolean, stacked?: boolean, compact?: boolean
}>()
const lookup = useIpAliases()
const alias = computed(() => props.resolved ?? lookup.value(props.address, props.port))
const raw = computed(() => (props.address || '—') + (props.showPort ? ':' + (props.port ?? '—') : ''))
const hint = computed(() => {
  const full = props.port && !props.showPort ? raw.value + ':' + props.port : raw.value
  return alias.value ? alias.value.name + ' · ' + full : full
})
</script>

<template>
  <span class="host" :class="{ stacked, compact }" :title="hint">
    <strong v-if="alias" class="host-label"><i v-if="alias.color" :style="{ backgroundColor: alias.color }" />{{ alias.name }}</strong>
    <template v-if="alias && !stacked"> · </template><span class="raw">{{ raw }}</span>
  </span>
</template>

<style scoped>
.host { overflow-wrap: anywhere }
.host-label { font-weight: 600; color: #233d60 }
.host-label i { display: inline-block; vertical-align: 1px; margin-right: 4px; width: 7px; height: 7px; border-radius: 50%; box-shadow: inset 0 0 0 1px #0002 }
.stacked .host-label { display: block; white-space: nowrap; text-overflow: ellipsis; overflow: hidden }
.raw { user-select: all }
.stacked .host-label + .raw { color: var(--ui-muted); font-weight: 400 }
.compact .raw { user-select: auto }
</style>
