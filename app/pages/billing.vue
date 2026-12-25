<script setup lang="ts">
const { t } = useUiLanguage()
useHead(()=>({title:t('Биллинг')+' · VoIPmonitor'}))
</script>

<template>
  <NativeBilling />
</template>
