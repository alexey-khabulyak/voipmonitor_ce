<script setup lang="ts">
import type { CdrSearch } from '#shared/cdrSearch'
import { codecFamilies, directions, endpointKeys, metrics, metricKeys, rtpFields, rtpSides, type RtpSide } from '#shared/rtp'

const { t } = useUiLanguage()
const draft = defineModel<CdrSearch>({ required: true })
const bounds = ['Min', 'Max'] as const
function changeState(side: RtpSide) {
  if (draft.value[side] !== 'absent') return
  for (const field of endpointKeys) delete draft.value[`${side}${field}`]
  for (const metric of metricKeys) {
    for (const bound of bounds) delete draft.value[`${side}${metric}${bound}`]
  }
}
</script>

<template>
  <div class="row heading">
    <span>{{ t('Поток') }}</span><span v-for="side in rtpSides" :key="side">{{ directions[side] }}</span>
  </div>
  <div class="row">
    <span>RTP</span>
    <select v-for="side in rtpSides" :key="side" v-model="draft[side]" class="control"
            :name="side" :aria-label="t(searchLabels[side])" @change="changeState(side)">
      <option :value="undefined">{{ t('Любой') }}</option>
      <option value="present">{{ t('Есть') }}</option>
      <option value="absent">{{ t('Нет') }}</option>
    </select>
  </div>
  <div v-for="field in endpointKeys" :key="field" class="row">
    <span>{{ t(rtpFields[field]) }}</span>
    <input v-for="side in rtpSides" :key="side" v-model.trim="draft[`${side}${field}`]"
           :name="side + field" :aria-label="t(searchLabels[`${side}${field}`])" class="control"
           :disabled="draft[side] === 'absent'" :maxlength="field.endsWith('Port') ? 5 : 20"
           :inputmode="field.endsWith('Port') ? 'numeric' : 'text'"
           :list="field === 'Codec' ? 'codecs' : undefined" :placeholder="field === 'Codec' ? t('Имя или ID') : undefined">
  </div>
  <datalist id="codecs">
    <option v-for="(_, name) in codecFamilies" :key="name" :value="name" />
  </datalist>
  <div class="row heading">
    <span>{{ t('Качество') }}</span><span v-for="side in rtpSides" :key="side">{{ directions[side] }}</span>
  </div>
  <div v-for="key in metricKeys" :key="key" class="row">
    <span>{{ t(metrics[key].label) }}{{ metrics[key].unit ? ', ' + t(metrics[key].unit) : '' }}</span>
    <div v-for="side in rtpSides" :key="side" class="range">
      <input v-for="bound in bounds" :key="bound" v-model.trim="draft[`${side}${key}${bound}`]"
             class="control" :name="side + key + bound" :aria-label="t(searchLabels[`${side}${key}${bound}`])"
             :placeholder="bound === 'Min' ? t('от') : t('до')" inputmode="decimal" maxlength="10"
             :disabled="draft[side] === 'absent'">
    </div>
  </div>
  <p>{{ t('A — вызывающий абонент, B — вызываемый. Условия в каждом направлении должны совпасть в одном потоке. Обе границы включены. Неизвестные показатели в диапазон не входят.') }}</p>
</template>

<style scoped>
.row { display: grid; grid-template-columns: 102px repeat(2, minmax(0, 1fr)); gap: 8px; align-items: center; padding: 3px 10px }
.heading { padding-block: 5px; background: var(--ui-heading); border-block: 1px solid var(--ui-line); font-weight: 600; margin-block: 4px }
.heading:first-child { margin-top: 0; border-top: 0 }
.range { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px }
.row .control { width: 100%; min-width: 0; font-weight: 400; padding-inline: 6px; color: #17243b }
.row .control:disabled { background: var(--ui-toolbar); color: var(--ui-muted) }
p { padding: 6px 10px 8px; font-weight: 400; color: var(--ui-muted) }
@media (max-width: 510px) {
  .row { grid-template-columns: 80px repeat(2, minmax(0, 1fr)); gap: 5px; padding-inline: 6px }
  .row .control { height: 33px; padding-inline: 4px }
  .range { grid-template-columns: minmax(0, 1fr) }
}
</style>
