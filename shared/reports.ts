import { z } from 'zod'
import { csvText } from './csvText.ts'
import { instant, subscriber, sipClassFilter } from './cdrTemplates.ts'
import { rtpSides, directions, type RtpSide } from './rtp.ts'
import { reportConditions, type CdrSearch } from './cdrSearch.ts'
import type { SummaryDefinition } from './reportSchedule.ts'
import { summaryLabels } from './cdrSummary.ts'
import { wallTime } from './wallTime.ts'
import { translate, type UiLanguage } from './i18n.ts'

export const reportFilters = z.strictObject({
  ...reportConditions,
  from: instant, to: instant, number: subscriber.default(''), sip: sipClassFilter.default('all'),
}).refine(v => v.from < v.to && Date.parse(v.to) - Date.parse(v.from) <= 31 * 86400000)

export type ReportFilters = z.infer<typeof reportFilters>
export const issueRules = {
  Mos: { name: 'MOS < 3,5', bound: 35, scale: 10 },
  Loss: { name: 'Потери ≥ 1 %', bound: 1000, scale: 1000 },
  Jitter: { name: 'Джиттер ≥ 30 мс', bound: 300, scale: 10 },
}
export type IssueKey = keyof typeof issueRules
export function issueFilter(side: RtpSide, key: IssueKey): CdrSearch {
  const { bound, scale } = issueRules[key]
  return key === 'Mos' ? { [side + key + 'Max']: String((bound - 1) / scale) }
    : { [side + key + 'Min']: String(bound / scale) }
}
type Rates = { calls: number, answered: number, asr: number | null, acd: number | null, pdd: number | null }
type Quality = { calls: number, streams: number, Mos: number | null, Loss: number | null, Jitter: number | null }
export type ReportResult = {
  filters: ReportFilters, generated: number, unknown: number,
  total: Rates & { minutes: number, ner: number | null, seer: number | null },
  sip: (Rates & { value: string, minutes: number })[],
  grouped?: { definition: SummaryDefinition, rows: ReportResult['sip'] },
  points: (Rates & { from: number, to: number } & Record<RtpSide, Quality>)[],
  sides: Record<RtpSide, Quality>,
  issues: { side: RtpSide, key: IssueKey, streams: number, calls: number }[],
}
export const reportTabs = { calls: 'Звонки', trends: 'Тренды', quality: 'Качество RTP', issues: 'Проблемы' }
export type ReportTab = keyof typeof reportTabs
type Cell = string | number | null
export type ReportRow = {
  from: number, to: number, values: Cell[], terms: CdrSearch, total?: boolean,
}
export type ReportTable = { columns: string[], rows: ReportRow[], countIndex: number }

type CallSummary = Pick<ReportResult,'total'|'filters'|'grouped'|'sip'>
export function callsTable(report: CallSummary, language: UiLanguage): ReportTable {
  const t = (key: string) => translate(language, key)
  const period = { from: Date.parse(report.filters.from), to: Date.parse(report.filters.to) }
  const key = report.grouped?.definition.dimension ?? 'summarySip'
  const columns = [summaryLabels[key], 'Попытки', 'Отвечено', 'ASR, %', 'ACD, с', 'PDD, с', 'Разговор, мин'].map(t)
  const values = (name:string, r:Rates & {minutes:number}) =>
    [name, r.calls, r.answered, r.asr, r.acd, r.pdd, r.minutes]
  const rows: ReportRow[] = [{...period, total:true, terms:{}, values:values(t('Итого'),report.total)}]
  for (const r of report.grouped?.rows ?? report.sip)
    rows.push({...period,terms:{[key]:r.value},values:values(r.value==='missing'?t('Нет данных'):r.value,r)})
  return {columns,countIndex:1,rows}
}

export function reportTable(report: ReportResult, tab: ReportTab, language: UiLanguage): ReportTable {
  const t = (key: string) => translate(language, key)
  const period = { from: Date.parse(report.filters.from), to: Date.parse(report.filters.to) }
  const metrics = (r: Rates) => [r.calls, r.answered, r.asr, r.acd, r.pdd]
  const labels = ['Попытки', 'Отвечено', 'ASR, %', 'ACD, с', 'PDD, с']
  const rows: ReportRow[] = []
  function table(columns: string[], countIndex: number) {
    return { columns: columns.map(t), countIndex, rows }
  }
  const sipName = (code: string) => code === 'missing' ? t('Нет данных') : code
  if (tab === 'calls') return callsTable(report, language)
  if (tab === 'trends') {
    for (const point of report.points) rows.push({ from: point.from, to: point.to, terms: {}, values: metrics(point) })
    return table(labels, 0)
  }
  if (tab === 'quality') {
    function add(side: RtpSide, q: Quality, from: number, to: number, total: boolean) {
      rows.push({ from, to, total, terms: { [side]: 'present' },
        values: [directions[side], q.calls, q.streams, q.Mos, q.Loss, q.Jitter] })
    }
    for (const side of rtpSides) add(side, report.sides[side], period.from, period.to, true)
    for (const p of report.points) for (const side of rtpSides) add(side, p[side], p.from, p.to, false)
    return table(['Направление', 'Звонки', 'Потоки RTP', 'MOS', 'Потери, %', 'Джиттер, мс'], 1)
  }
  for (const r of report.issues) rows.push({ ...period, terms: issueFilter(r.side, r.key),
    values: [t(issueRules[r.key].name), directions[r.side], r.calls, r.streams] })
  for (const r of report.sip) {
    const code = Number(r.value)
    if (code >= 200 && code < 400 || code === 401 || code === 407) continue
    rows.push({ ...period, terms: { summarySip: r.value }, values: ['SIP ' + sipName(r.value), '—', r.calls, null] })
  }
  return table(['Условие', 'Направление', 'Звонки', 'Потоки RTP'], 2)
}

export function reportCsv(report: ReportResult, tab: ReportTab, language: UiLanguage, zone: string) {
  return tableCsv(report,tab,language,zone,reportTable(report,tab,language))
}

export function tableCsv(report: Pick<CallSummary,'filters'|'grouped'>, tab: ReportTab, language: UiLanguage,
                         zone: string, { columns, rows }: ReportTable) {
  const t = (key: string) => translate(language, key)
  const separator = language === 'ru' ? ';' : ','
  function quote(cell: Cell) {
    let value = String(cell ?? '')
    if (typeof cell === 'number') {
      value = String(Number(cell.toFixed(tab === 'quality' ? 3 : 2)))
      if (language === 'ru') value = value.replace('.', ',')
    } else value = csvText(value)
    return '"' + value.replaceAll('"', '""') + '"'
  }
  const date = (ms: number) => wallTime(ms, zone).replace('T', ' ')
  const line = (cells: Cell[]) => cells.map(quote).join(separator) + '\r\n'
  const conditions = [report.filters.onlyConnected && t('Только с соединением'),
    report.filters.onlyCdrWithRtp && t('Только CDR с RTP')].filter(Boolean).join(' · ')
  const detail = tab === 'calls' ? (report.grouped ? summaryLabels[report.grouped.definition.dimension] : 'Ответ SIP') : tab === 'issues' ? 'Условие' : 'Интервал'
  return '\uFEFF' + line([t('Тип строки'), t('С') + ' (' + zone + ')', t('До') + ' (' + zone + ')',
    t('С') + ' (UTC ISO)', t('До') + ' (UTC ISO)', t('Номер'), t('Класс SIP'), ...(conditions ? [t('Условия')] : []), ...columns]) +
    rows.map(row => line([t(row.total ? 'Итого' : detail), date(row.from), date(row.to),
      new Date(row.from).toISOString(), new Date(row.to).toISOString(),
      report.filters.number, report.filters.sip === 'all' ? t('Все ответы SIP') : report.filters.sip + 'xx',
      ...(conditions ? [conditions] : []), ...row.values])).join('')
}
