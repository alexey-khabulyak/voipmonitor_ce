<script setup lang="ts">
import type { NuxtError } from '#app'

const props = defineProps<{ error: NuxtError }>()
const { language, t } = useUiLanguage()
const message = computed(() => props.error.statusCode === 404
  ? t('Страница не найдена') : t('Не удалось открыть страницу'))
useHead(() => ({ htmlAttrs: { lang: language.value }, title: message.value + ' · VoIPmonitor' }))
</script>

<template>
  <main class="compact-ui">
    <header class="topbar"><span class="brand">VoIPmonitor</span><LanguageSelect /></header>
    <h1>{{ error.statusCode }} · {{ message }}</h1>
    <button class="action primary" @click="clearError({ redirect: '/calls' })">{{ t('Вернуться к журналу') }}</button>
  </main>
</template>

<style scoped>
.topbar { height: 32px; justify-content: space-between; margin: 0; padding-inline: 10px }
h1 { margin: 16px 10px 8px; font-size: 15px; font-weight: 600 }
button { margin-left: 10px }
</style>
