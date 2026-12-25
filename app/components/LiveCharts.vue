<script setup lang="ts">
import type { LiveCall } from '#shared/live'
import { liveDistribution, type LiveSelection } from '~/utils/liveDistribution'

const props = defineProps<{ rows: LiveCall[] }>()
const emit = defineEmits<{ select: [filters:LiveSelection] }>()
const { t, locale } = useUiLanguage()
const charts = computed(() => (['source','destination'] as const).map(side =>
  ({ side, groups:liveDistribution(props.rows,side) })))
const percent = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits:1 }))
</script>

<template>
  <div class="charts">
    <section v-for="{ side,groups } in charts" :key="side" :class="side">
      <h2 class="entry"><span>{{ t(liveFields[side]) }}</span><span>{{ t('Звонки') }}</span><span>{{ t('Доля') }}</span></h2>
      <button v-for="group in groups" :key="group.ip" class="entry" :disabled="!group.ip"
              :title="group.ip ? t('Показать звонки ·') + ' ' + group.ip : undefined"
              @click="emit('select',{ [side]:group.ip })">
        <HostAddress v-if="group.ip" :address="group.ip" stacked compact />
        <span v-else>{{ t('IP неизвестен') }}</span>
        <span class="meter"><i :style="{ width:group.share + '%' }" /></span>
        <strong>{{ group.count }}</strong>
        <span>{{ group.share < 0.1 ? '<' + percent.format(0.1) : percent.format(group.share) }}%</span>
      </button>
    </section>
  </div>
</template>

<style scoped>
.charts { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); align-items:start; color:var(--ui-label) }
section + section { border-left:1px solid var(--ui-line) }
.entry { display:grid; grid-template-columns:minmax(105px,38%) 1fr 54px 52px; width:100%; min-height:28px; padding:3px 9px;
  align-items:center; gap:5px; text-align:right; border-bottom:1px solid var(--ui-line) }
.entry > :first-child { text-align:left; min-width:0 }
h2 { position:sticky; top:0; z-index:1; background:var(--ui-heading); font-weight:600 }
h2 span:first-child { grid-column:span 2 }
button:not(:disabled):hover { background:#edf5ff }
button:not(:disabled) { color:#1551ac }
button:disabled { color:var(--ui-muted); opacity:1 }
.meter { height:10px; background:#edf2f8; border-radius:2px; overflow:hidden }
.meter i { display:block; min-width:1px; height:100%; background:#3977c6 }
.destination .meter i { background:#168475 }
@container (max-width:780px) {
  .charts { grid-template-columns:minmax(0,1fr) }
  section + section { border-left:none }
  button.entry { min-height:36px }
}
</style>
