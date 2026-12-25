<script setup lang="ts">
const { language, saveLanguage, t } = useUiLanguage()
const props=defineProps<{ personal?:boolean }>()
const emit=defineEmits<{ save:[value:string] }>()
</script>

<template>
  <select v-model="language" @change="props.personal ? emit('save',language) : saveLanguage()" class="language" :aria-label="t('Язык')" :title="t('Язык')">
    <option value="en" lang="en">English</option>
    <option value="ru" lang="ru">Русский</option>
  </select>
</template>
