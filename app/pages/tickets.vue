<script setup lang="ts">
const { t } = useUiLanguage()
useHead(() => ({ title: t('Обращения') + ' · VoIPmonitor' }))
</script>

<template>
  <NativeTickets />
</template>
