<script setup lang="ts">
import { labels, rtpLabels, widgetRows } from '~/lib/panel-data'
import type { DashboardReport } from '~/composables/useDashboardReport'
import { trafficMetrics, type Widget, type Dashboard, type DashboardRange } from '#shared/dashboard'
import { defaultQuery, viewFragment } from '#shared/cdrLinks'
import { directions, type RtpSide } from '#shared/rtp'
import type { CdrSearch } from '#shared/cdrSearch'

const props = defineProps<{ id: Widget, data: DashboardReport }>()
const metric = defineModel<Dashboard['metric']>('metric', { required: true })
const { can } = useAccess()
const { t, locale } = useUiLanguage()
const { formatTime } = useTimeZone()
const format = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 }))
const precision = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 3 }))
const display = (n: number | null) => n == null ? '—' : format.value.format(n)
function link(terms: CdrSearch = {}, period: DashboardRange = props.data.range) {
  return '/calls' + viewFragment({ ...defaultQuery, hours: undefined, ...period, ...terms }, [])
}
function ipLink(side: RtpSide, ip: string) {
  return link({ [side + (props.id === 'sources' ? 'SrcIp' : 'DstIp')]: ip })
}
const max = computed(() => Math.max(0, ...props.data.points.map(p => p[metric.value] ?? 0)))
const hover = ref<number>()
const point = computed(() => hover.value == null ? undefined : props.data.points[hover.value])
const time = (ms: number) => new Date(ms).toISOString().slice(0, 19) + 'Z'
function caption(p: DashboardReport['points'][number]) {
  return formatTime(p.from, true) + ' – ' + formatTime(p.to, true) + ' · ' + display(p[metric.value])
}
const csv = computed(() => widgetRows(props.id,props.data,metric.value,t,formatTime))
defineExpose({ csv })
</script>

<template>
  <div v-if="!data.total.calls" class="vm-empty">{{ t('Звонков не найдено') }}</div>
  <div v-else-if="id === 'summary'" class="summary-list">
    <div v-for="(label, key) of labels" :key="key">
      <span>{{ t(label) }}</span>
      <a v-if="key === 'calls' && can('calls')" :href="link()" :title="t('Открыть CDR')" target="_blank" rel="noopener">{{ display(data.total.calls) }} ↗</a>
      <strong v-else>{{ display(data.total[key]) }}</strong>
    </div>
  </div>
  <div v-else-if="id === 'traffic'" class="traffic">
    <div class="legend">
      <select v-model="metric" class="control" :aria-label="t('Показатель')">
        <option v-for="key in trafficMetrics" :key="key" :value="key">{{ t(labels[key]) }}</option>
      </select>
      <span>{{ point ? caption(point) : t('Пик') + ' · ' + display(data.points.some(p => p[metric] != null) ? max : null) }}</span>
    </div>
    <div class="track">
      <div class="axis" :style="{ minWidth: data.points.length * 7 + 'px' }">
        <div class="bars" @mouseleave="hover = undefined">
          <CdrJournalLink v-for="(p, index) in data.points" :key="p.from" :aria-label="caption(p)" :title="caption(p)"
            :href="link({}, { from: time(p.from), to: time(p.to) })"
            @mouseenter="hover = index" @focus="hover = index" @blur="hover = undefined">
            <span v-if="p[metric] != null" :style="{ height: (p[metric]! / (max || 1) * 100) + '%' }" />
          </CdrJournalLink>
        </div>
        <div class="times">
          <span>{{ formatTime(Date.parse(data.range.from), true) }}</span>
          <span>{{ formatTime(Date.parse(data.range.to), true) }}</span>
        </div>
      </div>
    </div>
  </div>
  <div v-else-if="id === 'sip'" class="list">
    <div class="response columns"><span>SIP</span><span>{{ t('Доля') }}</span><span>CDR</span><span>%</span></div>
    <CdrJournalLink v-for="row in data.sip" :key="row.value" class="response line"
      :href="link({ summarySip: row.value })">
      <span :class="sipClass(Number(row.value))">{{ row.value === 'missing' ? t('Нет данных') : row.value }}</span>
      <span class="meter"><i :style="{ width: row.calls * 100 / data.total.calls + '%' }" /></span>
      <span>{{ display(row.calls) }}</span><span>{{ display(row.calls * 100 / data.total.calls) }}</span>
    </CdrJournalLink>
  </div>
  <div v-else-if="id === 'quality'" class="list">
    <div class="quality columns">
      <span>{{ t('Показатель') }}</span>
      <CdrJournalLink v-for="row in data.sides" :key="row.side" :href="link({ [row.side]: 'present' })" arrow>{{ directions[row.side] }}</CdrJournalLink>
    </div>
    <div v-for="(label, key) of rtpLabels" :key="key" class="quality line">
      <span>{{ t(label) }}</span>
      <span v-for="row in data.sides" :key="row.side">{{ row[key] == null ? '—' : precision.format(row[key]) }}</span>
    </div>
    <p v-if="data.unknown" class="line">{{ t('Без направления') }} · {{ display(data.unknown) }}</p>
  </div>
  <div v-else-if="id === 'timing'" class="list">
    <div class="timing columns"><span>{{ t('Показатель') }}</span><span>P50</span><span>P90</span><span>P95</span></div>
    <div class="timing line"><span>{{ t('Разговор, с') }}</span>
      <span v-for="key in ['talk50','talk90','talk95'] as const" :key="key">{{ display(data.total[key]) }}</span>
    </div>
    <div class="timing line"><span>{{ t('PDD, с') }}</span>
      <span v-for="key in ['pdd50','pdd90','pdd95'] as const" :key="key">{{ display(data.total[key]) }}</span>
    </div>
    <div class="counts"><span>{{ t('Отвечено') }} · {{ display(data.total.answered) }}</span>
      <span>{{ t('Замеры PDD') }} · {{ display(data.total.delays) }}</span></div>
  </div>
  <div v-else-if="id === 'sources' || id === 'destinations'" class="list">
    <div class="ip columns"><span>IP · {{ t('Топ-10') }}</span><span>RTP</span><span>CDR</span><span>MOS</span></div>
    <div v-if="!data[id].length" class="vm-empty">{{ t('Нет данных') }}</div>
    <CdrJournalLink v-for="row in data[id]" :key="row.ip + row.side" class="ip line"
      :href="ipLink(row.side, row.ip)">
      <span><b>{{ directions[row.side] }}</b> <HostAddress :address="row.ip" compact /></span>
      <span>{{ display(row.streams) }}</span><span>{{ display(row.calls) }}</span><span>{{ display(row.Mos) }}</span>
    </CdrJournalLink>
  </div>
</template>

<style scoped>
a { color: #155ba8; font-weight: 600 }
a:hover { text-decoration: underline }
a:focus-visible { outline: 2px solid #3882cd; outline-offset: -2px }
.summary-list { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); flex: 1; align-content: stretch }
.summary-list > div { display: flex; justify-content: space-between; align-items: center; gap: 5px; padding: 5px 12px; border-bottom: 1px solid var(--ui-line); color: var(--ui-muted) }
.summary-list > div:nth-child(odd) { border-right: 1px solid var(--ui-line) }
.summary-list strong, .summary-list a { font-size: 15px; font-weight: 600 }
.summary-list strong { color: #17243b }
.traffic { padding: 5px 10px 4px; color: var(--ui-muted) }
.legend, .times, .counts { display: flex; justify-content: space-between; align-items: center; gap: 5px; flex-wrap: wrap }
.legend { min-height: 31px; margin-bottom: 6px }
.legend .control { width: auto }
.track { overflow-x: auto }
.bars { display: flex; height: 101px; border-block: 1px solid var(--ui-line);
  background: linear-gradient(var(--ui-line),var(--ui-line)) center / 100% 1px no-repeat }
.bars > * { min-width: 0; flex: 1; display: flex; align-items: end; justify-content: center }
.bars > * > span { background: #3477c8; width: 82%; min-height: 2px; border-radius: 2px 2px 0 0 }
.bars a:is(:hover,:focus-visible) { background: #e6effc }
.bars a:is(:hover,:focus-visible) span { background: #1255a2 }
.times { padding-top: 3px; font-size: 11px }
.list { height: 170px; overflow: auto }
.line, .columns { display: grid; align-items: center; gap: 5px; padding: 4px 10px; text-align: right; border-bottom: 1px solid var(--ui-line) }
.columns { position: sticky; top: 0; color: var(--ui-label); font-weight: 600; background: var(--ui-toolbar) }
.line > :first-child, .columns > :first-child { text-align: left; min-width: 0; overflow-wrap: anywhere }
.line:hover { background: #edf5ff }
.response { grid-template-columns: 74px 1fr 78px 52px }
.response > :nth-child(2) { text-align: left }
.meter { height: 8px; background: #edf2f7 }
.meter i { display: block; min-width: 2px; height: 100%; background: #6798d2 }
.quality { grid-template-columns: 1.4fr 1fr 1fr }
.ip { grid-template-columns: minmax(0, 1fr) repeat(3, 14%) }
.ip b { display: inline-block; font-weight: 500; color: var(--ui-muted); margin-right: 6px }
.timing { grid-template-columns: 1.6fr repeat(3, 1fr); min-height: 37px }
.counts { color: var(--ui-muted); padding: 10px }
@container (max-width: 440px) {
  .summary-list > div { padding: 6px; flex-wrap: wrap }
  .summary-list strong, .summary-list a { font-size: 13px }
  .line, .columns { padding-inline: 5px; overflow-wrap: anywhere }
  .legend { font-size: 11px }
  .ip { grid-template-columns: minmax(0, 1fr) repeat(3, 16%) }
  .times { font-size: 10px }
}
</style>
