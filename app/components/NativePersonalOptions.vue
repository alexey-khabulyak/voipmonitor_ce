<script setup lang="ts">
const { t }=useUiLanguage()
const { read,save,readOnly }=useProfileSettings()
const separator=ref(read('csvSeparator'))
const confirm=ref(read('confirmClose'))
</script>

<template>
  <div v-if="separator!==null || confirm!==null" class="vm-bar personal">
    <strong>{{ t('Мои настройки') }}</strong>
    <label v-if="separator!==null">
      {{ t('Разделитель CSV') }}
      <select v-model="separator" class="control" :disabled="readOnly('csvSeparator')" @change="save('csvSeparator',separator!)">
        <option value="comma">{{ t('Запятая') }} (,)</option>
        <option value="semicolon">{{ t('Точка с запятой') }} (;)</option>
      </select>
    </label>
    <label v-if="confirm!==null">
      <input v-model="confirm" type="checkbox" true-value="1" false-value="0" :disabled="readOnly('confirmClose')"
             @change="save('confirmClose',confirm!)">
      {{ t('Подтверждать закрытие вкладки') }}
    </label>
  </div>
</template>

<style scoped>
.personal { flex-wrap:wrap; gap:5px 16px; padding:5px 8px; font-size:12px }
.personal label { display:flex; align-items:center; gap:5px; max-width:100% }
.personal select { min-width:0 }
.personal input { accent-color:#215cd9 }
</style>
