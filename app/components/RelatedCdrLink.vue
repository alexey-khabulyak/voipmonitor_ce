<script setup lang="ts">
import { callFragment, type CallKey } from '#shared/cdrLinks'

defineProps<{ row: CallKey }>()
const { can } = useAccess()
const { t } = useUiLanguage()
</script>

<template>
  <NuxtLink v-if="can('details')" :to="{ path:'/calls', hash:callFragment(row) }" target="_blank"
            rel="noopener noreferrer" :title="t('Открыть CDR в новой вкладке')"><slot /></NuxtLink>
  <div v-else><slot /></div>
</template>
