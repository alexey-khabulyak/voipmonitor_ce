import type { InternalApi } from 'nitropack/types'
import { duration, type CallRecord } from '../utils/cdr.ts'
import { codecName, mosScore } from '../../shared/cdr.ts'
import { translate, type UiLanguage } from '../../shared/i18n.ts'
import { parseSdp } from '../../shared/sdp.ts'
import { lossPercent } from '../../shared/rtcp.ts'
import { qualityPoints, traceSegments, type QualityCapture } from '../../shared/quality.ts'
import type { SipFlow } from '../../shared/sipFlow.ts'
import type { NumberMask } from '../../shared/visibility.ts'

export const reportSections = {
  basic: 'Основные данные звонка', sip: 'Обмен SIP и SDP', media: 'Потоки RTP, RTCP и MOS',
  quality: 'Графики качества RTP', legs: 'Связанные плечи', pcap: 'PCAP', wav: 'WAV',
} as const
export type ReportSection = keyof typeof reportSections
export const reportIpNotice = 'Замена IPv4 и удаление звука применяются только к PCAP. В нём могут остаться номера, Call-ID и текст SIP. HTML может содержать исходные IP и номера. Вложение WAV сохраняет звук.'
export type ReportData = {
  pcapIpRevision?: number
  sip?: SipFlow
  rtp?: InternalApi['/api/calls/:id/rtp']['get']
  rtcp?: InternalApi['/api/calls/:id/rtcp-summary']['get']
  quality?: QualityCapture
  legs?: InternalApi['/api/calls/:id/legs']['get']
  files: { name: string, input: Blob }[]
  warnings: { section: string, message: string }[]
}

type Cell = string | number | null | undefined
function escape(value: Cell) {
  return String(value == null || value === '' ? '—' : value).replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}
const paragraph = (value: string) => '<p>' + escape(value) + '</p>'
const section = (name: string, content: string) => '<section><h2>' + escape(name) + '</h2>' + content + '</section>'
const endpoint = (host: string | null, port: number | null) => host ? host + (port == null ? '' : ':' + port) : '—'
const direction = (n: number | null) => n === 4 ? 'A → B' : n === 8 ? 'B → A' : '—'
const styles = `
*{box-sizing:border-box}body{max-width:1120px;margin:0 auto;padding:12px;color:#17263d;background:#fff;font:13px/1.45 "Segoe UI",Arial,sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
header{border-bottom:2px solid #2461b4;padding-bottom:7px;color:#43556e}
h1{font-size:18px;margin:0 0 3px;color:#173965}h2{font-size:14px;background:#edf2f8;padding:5px 7px;margin:14px 0 0;border-top:1px solid #ced8e5}
p{margin:5px 0;white-space:pre-wrap}aside{border-left:3px solid #c47814;padding:1px 8px;background:#fff7e7;margin-top:8px}
.scroll{overflow:auto}table{width:100%;border-collapse:collapse;font-size:12px}th,td{text-align:left;vertical-align:top;padding:4px 7px;border-bottom:1px solid #dde4ee}
th{color:#41526a;background:#f6f9fc;font-weight:600}tbody tr:nth-child(even){background:#fafbfd}
figure{margin:8px 0;break-inside:avoid}figcaption{font-size:12px;font-weight:600}svg{display:block;width:100%;background:#f6f9fc;border-block:1px solid #dce5ef}
.axis{display:flex;justify-content:space-between;color:#43556e;font-size:11px}
@media screen and (max-width:620px){
  body{padding:7px}thead{display:none}table,tbody,tr{display:block}
  tbody tr{padding:4px 0;border-bottom:1px solid #c8d6e5}
  td{display:grid;grid-template-columns:38% minmax(0,1fr);gap:6px;border:0;padding:2px 6px}
  td::before{content:attr(data-label);font-weight:600;color:#475c76}
  .axis{font-size:10px;gap:8px}svg{min-height:56px}
}
@media print{body{padding:0}.scroll{overflow:visible}.scroll table{min-width:0;font-size:9px}h2,header{break-after:avoid}tr{break-inside:avoid}}
`

// A standalone, script-free document. Only explicitly formatted fields reach the HTML.
export function reportHtml(call: CallRecord, sections: ReportSection[], comment: string, data: ReportData,
                           language: UiLanguage, zone: string, mask?: NumberMask,
                           sensorTime = (date: string) => Date.parse(date.replace(' ', 'T') + 'Z')) {
  // A stale tab must never put an unmasked value or a longer suffix in the document.
  function party(value: string | null) {
    if (!mask || !value) return value
    const limit = mask === 'hidden' ? 0 : mask === 'last2' ? 2 : 4
    return /^\*{4}\d{0,4}$/.test(value) && value.length <= 4 + limit ? value : '****'
  }
  const t = (key: string) => translate(language, key)
  const locale = language === 'ru' ? 'ru-RU' : 'en-GB'
  const clock = new Intl.DateTimeFormat(locale, { timeZone: zone, dateStyle: 'short', timeStyle: 'medium' })
  const time = (date: string) => Number.isFinite(sensorTime(date)) ? clock.format(sensorTime(date)) : '—'
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 })
  const metric = (n: number | null, scale = 1) => n == null ? '—' : number.format(n / scale)
  const empty = paragraph(t('Нет данных'))
  function table(headers: string[], rows: Cell[][]) {
    if (!rows.length) return empty
    const cells = (row: Cell[], tag: 'th' | 'td') => '<tr>' + row.map((v, i) => {
      const attr = tag === 'td' ? ' data-label="' + escape(headers[i]) + '"' : ' scope="col"'
      return '<' + tag + attr + '>' + escape(v) + '</' + tag + '>'
    }).join('') + '</tr>'
    return '<div class="scroll"><table><thead>' + cells(headers, 'th') + '</thead><tbody>'
      + rows.map(row => cells(row, 'td')).join('') + '</tbody></table></div>'
  }
  const title = t('Отчёт о проблеме') + ' · CDR #' + call.ID
  const body: string[] = []
  if (mask) body.push(paragraph(t('Номера скрыты')))
  if (!mask && comment.trim()) body.push(section(t('Комментарий оператора'), paragraph(comment.trim())))
  if (sections.includes('basic')) {
    body.push(section(t(reportSections.basic), table([t('Откуда · A'), t('Куда · B'), t('Сенсор'), 'SIP', t('Длительность'), t('Разговор')], [
      [party(call.caller), party(call.called), call.id_sensor, call.lastSIPresponseNum || null, duration(call.duration), duration(call.connect_duration)],
    ]) + table(['SIP · A', 'SIP · B', t('Кодек'), 'PDD', t('Отбой')], [[
      endpoint(call.source, call.sourcePort), endpoint(call.destination, call.destinationPort), codecName(call.payload),
      call.progress_time == null ? null : metric(call.progress_time) + ' ' + t('с'),
      call.whohanged === 'caller' ? 'A' : call.whohanged === 'callee' ? 'B' : null,
    ]])))
  }
  if (!mask && sections.includes('sip') && data.sip) {
    const { messages } = data.sip
    const packets = messages.map((m, i) => [
      i + 1, clock.format(m.time / 1000) + '.' + String(m.time % 1000000).padStart(6, '0'),
      m.from, '→ ' + m.to, m.transport, m.cseq, [m.code, m.method, m.repeated ? '↻' : '', m.truncated ? '…' : ''].filter(Boolean).join(' '),
    ])
    body.push(section(t('Обмен SIP'), table(['#', t('Время'), t('Источник'), t('Назначение'), t('Транспорт'), 'CSeq', 'SIP'], packets)))
    const media = messages.flatMap((m, i) => !m.sdp || m.method === 'INFO' ? [] : parseSdp(m.body).map(s => [
      i + 1, s.type, s.protocol, endpoint(s.address, s.port), s.mode, s.ptime, s.formats.map(f => f.pt + (f.value ? ' ' + f.value : '')).join(', '),
    ]))
    body.push(section('SDP', table(['# SIP', t('Тип'), t('Протокол'), t('Адрес'), t('Режим'), 'ptime', t('Форматы')], media)))
  }
  if (sections.includes('media')) {
    body.push(section(t('Потоки RTP'), table([t('Поток'), t('Адреса'), t('Кодек'), 'SSRC', t('Принято / потери'),
      t('Потери, %'), t('Джиттер ср. / макс., мс'), 'MOS'], (data.rtp ?? []).map(r => [
      direction(r.direction), endpoint(r.source, r.sport) + ' → ' + endpoint(r.destination, r.dport), codecName(r.payload), r.ssrc,
      metric(r.received) + ' / ' + metric(r.loss), metric(r.packet_loss_perc_mult1000, 1000),
      metric(r.avgjitter_mult10, 10) + ' / ' + metric(r.maxjitter_mult10, 10), metric(r.mos, 10),
    ])) + paragraph(t('MOS мин.') + ' · A → B ' + metric(mosScore(call.a_mos_min_mult10), 10) + ' · B → A ' + metric(mosScore(call.b_mos_min_mult10), 10))))
    body.push(section('RTCP', table([t('Поток'), t('Потеряно'), t('Потери ср. / макс., %'), t('Джиттер ср. / макс., мс'), t('RTT ср. / макс., мс')],
      (data.rtcp?.sides ?? []).map(r => [direction(r.direction), metric(r.lost),
        metric(r.fraction == null ? null : lossPercent(r.fraction / 10)) + ' / ' + metric(r.maxFraction == null ? null : lossPercent(r.maxFraction)),
        metric(r.jitter, 10) + ' / ' + metric(r.peak), metric(r.roundTrip, 10) + ' / ' + metric(r.maxRoundTrip, 10)]))))
  }
  if (sections.includes('quality') && data.quality) {
    const figures: string[] = []
    for (const stream of data.quality.streams) {
      const points = qualityPoints({ ...data.quality, streams: [stream] }, false)
      if (!points.length) continue
      const start = points[0]!.time, end = points.at(-1)!.time
      const x = (ms: number) => 2 + 796 * (ms - start) / Math.max(1000, end - start)
      const name = direction(stream.direction) + ' · SSRC ' + stream.ssrc + ' · ' + codecName(stream.payload)
      for (const [key, label] of [['loss', t('Потери, %')], ['jitter', t('Джиттер, мс')], ['variation', t('Изменение задержки, мс')]] as const) {
        const segments = traceSegments(points, key, x)
        if (!segments.length) continue
        const max = points.reduce((v, p) => Math.max(v, p[key] ?? 0), 0)
        const paths = segments.map(segment => {
          const coords = segment.map(p => x(p.time).toFixed(1) + ',' + (77 - 74 * p[key]! / (max || 1)).toFixed(2))
          return 'M' + coords.join(' L') + (coords.length === 1 ? 'h1' : '')
        }).join(' ')
        figures.push('<figure><figcaption>' + escape(name + ' · ' + label + ' · ' + t('Максимум') + ' ' + metric(max))
          + '</figcaption><svg preserveAspectRatio="none" viewBox="0 0 800 80" xmlns="http://www.w3.org/2000/svg"><path fill="none" stroke="#2262b8" stroke-linecap="round" stroke-width="2" d="'
          + paths + '"/></svg><div class="axis"><span>' + escape(clock.format(start)) + '</span><span>' + escape(clock.format(end)) + '</span></div></figure>')
      }
    }
    body.push(section(t(reportSections.quality), figures.join('') || empty))
  }
  if (sections.includes('legs') && data.legs) {
    const reasons = { callId:'Общий Call-ID', header:'Общий заголовок', original:'Исходный Call-ID',
      numbers:'Оба номера', caller:'Номер A и узел SIP', called:'Номер B и узел SIP' }
    const legs = [...data.legs.matches, ...data.legs.candidates].map((r, i) => [
      '#' + r.ID, time(r.calldate), party(r.caller), party(r.called), r.lastSIPresponseNum || null, duration(r.duration),
      (i < data.legs!.matches.length ? '' : t('Возможное совпадение') + ' · ') + t(reasons[r.reason]),
    ])
    body.push(section(t(reportSections.legs), table(['CDR', t('Время'), 'A', 'B', 'SIP', t('Длительность'), t('Основание')], legs)))
  }
  if (!mask && data.files.length) {
    const notice = data.pcapIpRevision
      ? paragraph(t('PCAP с заменой IP') + ' · ' + t('Версия') + ' ' + data.pcapIpRevision) + paragraph(t(reportIpNotice)) : ''
    body.push(section(t('Вложения'), data.files.map(f => paragraph(f.name)).join('') + notice))
  }
  const warnings = data.warnings.map(w => paragraph(t(w.section) + ' · ' + t(w.message))).join('')
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title><style>${styles}</style></head>
<body><header><h1>${escape(title)}</h1>${escape(time(call.calldate) + ' · ' + zone)}</header>
${warnings ? '<aside>' + warnings + '</aside>' : ''}${body.join('')}</body></html>`
}
