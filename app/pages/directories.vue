<script setup lang="ts">
const { t } = useUiLanguage()
useHead(() => ({ title:t('Справочники') + ' · VoIPmonitor' }))
</script>

<template>
  <NativeCodebooks />
</template>
