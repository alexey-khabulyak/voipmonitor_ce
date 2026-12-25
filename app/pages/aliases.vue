<script setup lang="ts">
const { t } = useUiLanguage()
useHead(() => ({ title: t('Алиасы IP · VoIPmonitor') }))
</script>

<template>
  <NativeAliasDirectory />
</template>
