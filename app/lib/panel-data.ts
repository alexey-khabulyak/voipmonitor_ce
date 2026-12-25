import type { dashboardData } from '../../server/utils/dashboard.ts'
import type { Widget, Dashboard, DashboardRange, GridConfig } from '../../shared/dashboard.ts'
import { directions } from '../../shared/rtp.ts'
import { summaryLabels } from '../../shared/cdrSummary.ts'
import { comparisonGroups, type ChartSeries } from './chart-series.ts'
import type { PanelRows } from './panel-csv.ts'

type Translate = (key:string)=>string
type FormatTime = (ms:number,seconds:boolean)=>string
type GridRow = Record<GridConfig['sort'],number|null> & {key:string}
type Data = NonNullable<ReturnType<typeof dashboardData>>

export const labels = {
  calls: 'Попытки', answered: 'Отвечено', minutes: 'Разговор, мин', asr: 'ASR, %',
  acd: 'ACD, с', pdd: 'PDD, с', ner: 'NER, %', seer: 'SEER, %',
}
export const rtpLabels = { streams: 'Потоки RTP', calls: 'Звонки', Mos: 'MOS', Loss: 'Потери, %', Jitter: 'Джиттер, мс' }

export function widgetRows(id:Widget,data:Data,metric:Dashboard['metric'],t:Translate,formatTime:FormatTime):PanelRows {
  const total = data.total
  if (id === 'summary') return [Object.values(labels).map(l => t(l)), Object.keys(labels).map(k => total[k as keyof typeof labels])]
  if (id === 'traffic') return [[t('С'), t('До'), t(labels[metric])],
    ...data.points.map(p => [formatTime(p.from,true), formatTime(p.to,true), p[metric]])]
  if (id === 'sip') return [['SIP','CDR','%'], ...data.sip.map(r => [r.value, r.calls, total.calls ? 100*r.calls/total.calls : null])]
  if (id === 'timing') return [[t('Показатель'),'P50','P90','P95',t('Замеры PDD') + ' / CDR'],
    [t('Разговор, с'),total.talk50,total.talk90,total.talk95,total.answered],
    [t('PDD, с'),total.pdd50,total.pdd90,total.pdd95,total.delays]]
  if (id === 'quality') return [['RTP', ...Object.values(rtpLabels).map(k => t(k))],
    ...data.sides.map(r => [directions[r.side], r.streams, r.calls, r.Mos, r.Loss, r.Jitter]),
    [t('Без направления'), data.unknown, null, null, null, null]]
  if (id === 'sources' || id === 'destinations') return [['IP', 'RTP', t('Потоки RTP'), 'CDR', 'MOS'],
    ...data[id].map(r => [r.ip, directions[r.side], r.streams, r.calls, r.Mos])]
  return []
}

export function gridLabels(t:Translate) {
  return {
    calls: t('Попытки'), answered: t('Отвечено'), acd: t('ACD, с'), pdd: t('PDD, с'),
    mosA: 'MOS A', mosB: 'MOS B', lossA: t('Потери, %') + ' A', lossB: t('Потери, %') + ' B',
    delayA: t('Задержка RTP, мс') + ' A', delayB: t('Задержка RTP, мс') + ' B',
  }
}
export function sortGrid(rows:GridRow[],config:GridConfig) {
  const { sort, descending } = config
  return [...rows].sort((a,b) => {
    const x = a[sort], y = b[sort]
    return x == null || y == null ? Number(x == null) - Number(y == null) :
      (Number(x) - Number(y)) * (descending ? -1 : 1) || a.key.localeCompare(b.key)
  })
}

export function gridRows(sorted:GridRow[],config:GridConfig,t:Translate):PanelRows {
  const labels=gridLabels(t)
  return [[t(summaryLabels[config.group]), ...config.columns.map(k => labels[k])],
    ...sorted.map(row => [row.key, ...config.columns.map(k => row[k] == null ? null : Number(row[k]))])]
}

export const registrationColours = ['#00875e', '#c23838', '#2259b2', '#b06318', '#784eb6', '#576785']
export function seriesRows(points:{from:number,to:number}[], lines:{label:string,values:(number|null)[]}[],
                           t:Translate,formatTime:FormatTime):PanelRows {
  return [[t('С'), t('До'), ...lines.map(l => l.label)],
    ...points.map((p,i) => [formatTime(p.from,true), formatTime(p.to,true), ...lines.map(l => l.values[i])])]
}

export function chartPayload(range:DashboardRange, rows:ChartSeries[]) {
  return { ...range, comparisons: comparisonGroups(rows),
    overlap: rows.some(row => ['minimum','peak','average','immediate'].includes(String(row.metric))) || undefined }
}
