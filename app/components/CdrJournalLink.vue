<script setup lang="ts">
// Keep the metric and its layout available independently of journal access.
defineProps<{ href?: string, linkTitle?: string, arrow?: boolean }>()
const { can } = useAccess()
</script>

<template>
  <a v-if="href && can('calls')" :href="href" target="_blank" rel="noopener" :title="linkTitle"><slot />{{ arrow ? ' ↗' : '' }}</a>
  <span v-else><slot /></span>
</template>
