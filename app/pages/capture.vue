<script setup lang="ts">
const { t } = useUiLanguage()
useHead(() => ({ title:t('Правила захвата') + ' · VoIPmonitor' }))
</script>

<template>
  <NativeCapture />
</template>
