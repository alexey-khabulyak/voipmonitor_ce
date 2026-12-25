<script setup lang="ts">
import { ChevronLeft, ChevronRight } from '@lucide/vue'
import type { InternalApi } from 'nitropack/types'
import { directions, rtpSides, type RtpSide } from '#shared/rtp'
import { journalSelection, qualityRanges, qualityKeys, rangeConditions, type Quality } from '#shared/cdrCharts'
import { defaultQuery, viewFragment } from '#shared/cdrLinks'
import type { CdrSearch } from '#shared/cdrSearch'

type Report = InternalApi['/api/calls/charts']['post']
const props = defineProps<{ scope: Report['all'], filters: Report['filters'], tab: 'ip' | 'distribution' }>()
const { t, locale } = useUiLanguage()
const format = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 3 }))
const display = (n: number | null) => n == null ? '—' : format.value.format(n)
const source = ref(true)
const quality = ref<Quality>('Mos')
const labels = { streams: 'Потоки RTP', calls: 'Звонки', Mos: 'MOS', Loss: 'Потери, %', Jitter: 'Джиттер, мс' }
type Column = keyof typeof labels
const sort = ref<Column>('streams')
const asc = ref(false)
const page = ref(1)
const scroll = ref<HTMLElement>()
function order(key: Column) {
  asc.value = sort.value === key ? !asc.value : key === 'Mos'
  sort.value = key
}
const addresses = computed(() => rtpSides.flatMap(side => props.scope[side].ips
  .filter(row => row.source === source.value).map(row => ({ ...row, side })))
  .sort((a, b) => {
    const x = a[sort.value], y = b[sort.value]
    if (x == null || y == null) return Number(x == null) - Number(y == null)
    return (asc.value ? x - y : y - x) || a.ip.localeCompare(b.ip, 'en', { numeric: true }) || a.side.localeCompare(b.side)
  }))
const pages = computed(() => Math.ceil(addresses.value.length / 25))
const bins = computed(() => qualityRanges(quality.value).map(({ min, max }, index, list) => ({
  index, label: index === list.length - 1 ? '≥ ' + display(min) : min === max ? display(min) : display(min) + ' – ' + display(max),
})))
const peak = computed(() => Math.max(1, ...rtpSides.flatMap(side => props.scope[side].bins[quality.value].map(r => r.streams))))
function link(terms: CdrSearch) {
  return '/calls' + viewFragment({ ...defaultQuery, hours: undefined, ...journalSelection(props.filters), ...terms }, [])
}
function ipLink(side: RtpSide, ip: string) {
  return link({ [side + (source.value ? 'SrcIp' : 'DstIp')]: ip })
}
watch([addresses, quality, () => props.tab], () => { page.value = 1 })
watch([page, addresses, quality, () => props.tab], () => { if (scroll.value) scroll.value.scrollTop = 0 })
</script>

<template>
  <div class="vm-bar">
    <select v-if="tab === 'ip'" v-model="source" class="control" :aria-label="t('Группировка')">
      <option :value="true">{{ t('IP источника') }}</option><option :value="false">{{ t('IP назначения') }}</option>
    </select>
    <select v-else v-model="quality" class="control" :aria-label="t('Показатель RTP')">
      <option v-for="key in qualityKeys" :key="key" :value="key">{{ t(labels[key]) }}</option>
    </select>
    <CdrJournalLink v-for="side in rtpSides" :key="side" :href="link({ [side]: 'present' })">
      {{ directions[side] }} · {{ display(scope[side].streams) }} RTP / {{ display(scope[side].calls) }} CDR
    </CdrJournalLink>
    <div v-if="tab === 'ip' && pages > 1" class="pager">
      <button class="action" :disabled="page === 1" :aria-label="t('Назад')" @click="page--"><ChevronLeft :size="14" /></button>
      {{ page }} / {{ pages }}
      <button class="action" :disabled="page === pages" :aria-label="t('Далее')" @click="page++"><ChevronRight :size="14" /></button>
    </div>
  </div>
  <div ref="scroll" class="vm-scroll">
    <div v-if="!scope.rtpA.streams && !scope.rtpB.streams" class="vm-empty">{{ t('Нет потоков RTP с известным направлением') }}</div>
    <div v-else-if="tab === 'ip' && !addresses.length" class="vm-empty">{{ t('Нет данных') }}</div>
    <table v-else-if="tab === 'ip'" :aria-label="t('RTP по IP')">
      <thead><tr>
        <th>{{ source ? t('IP источника') : t('IP назначения') }}</th><th>{{ t('Направление') }}</th>
        <th v-for="(label, key) of labels" :key="key" :aria-sort="sort !== key ? 'none' : asc ? 'ascending' : 'descending'">
          <button @click="order(key)">{{ t(label) }}<span v-if="sort === key">{{ asc ? ' ↑' : ' ↓' }}</span></button>
        </th>
      </tr></thead>
      <tbody>
        <tr v-for="row in addresses.slice((page-1)*25, page*25)" :key="row.side + row.ip">
          <td><CdrJournalLink :href="ipLink(row.side, row.ip)"><HostAddress :address="row.ip" compact /></CdrJournalLink></td>
          <td>{{ directions[row.side] }}</td>
          <td v-for="(label, key) of labels" :key="key" :data-label="t(label)">{{ display(row[key]) }}</td>
        </tr>
      </tbody>
    </table>
    <table v-else class="distribution" :aria-label="t('Распределение')">
      <thead><tr>
        <th>{{ t(labels[quality]) }}</th>
        <th v-for="side in rtpSides" :key="side">{{ directions[side] }} · RTP / CDR</th>
      </tr></thead>
      <tbody>
        <tr v-for="bin of bins" :key="bin.index">
          <td>{{ bin.label }}</td>
          <td v-for="side in rtpSides" :key="side" :data-label="directions[side] + ' RTP / CDR'">
            <template v-for="entry in [scope[side].bins[quality][bin.index]!]" :key="side">
              <CdrJournalLink v-if="entry.streams" :href="link(rangeConditions(side, quality, bin.index))"
                :class="side" :style="{ '--share': 100 * entry.streams / peak + '%' }">
                {{ display(entry.streams) }} / {{ display(entry.calls) }}
              </CdrJournalLink>
              <span v-else>0 / 0</span>
            </template>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.vm-bar .control { width: auto }
.pager { display: flex; gap: 6px; align-items: center; margin-left: auto }
a { color: #155ba8; font-weight: 600 }
a:hover, th button:hover { text-decoration: underline }
.vm-scroll :is(td,th) { text-align: right }
.vm-scroll :is(td,th):first-child { width: 23%; text-align: left }
th button { width: 100%; text-align: right }
.distribution :is(.rtpA,.rtpB) { display: block; background: linear-gradient(to right,#dbedff var(--share), transparent var(--share)) }
.distribution .rtpB { background: linear-gradient(to right,#d4f3ea var(--share), transparent var(--share)); color: #076753 }
@container (max-width: 890px) {
  .vm-scroll :is(td,th):first-child { width: auto }
  .distribution td:first-child { grid-column: 1/-1 }
  .vm-scroll td[data-label] { grid-template-columns: 113px 1fr }
  td[data-label]::before { text-align: left }
}
</style>
