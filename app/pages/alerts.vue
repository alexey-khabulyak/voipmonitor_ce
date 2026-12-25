<script setup lang="ts">
const { t } = useUiLanguage()
useHead(() => ({ title: t('Оповещения') + ' · VoIPmonitor' }))
</script>

<template>
  <NativeAlerts />
</template>
