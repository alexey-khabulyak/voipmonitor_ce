import { sensorMs } from './sensor-clock.ts'
import { csvText } from '../../shared/csvText.ts'
import { translate, type UiLanguage } from '../../shared/i18n.ts'
import type { NativeActions } from '../../shared/access.ts'
import { cdrFields, simpleCdrFields, directionLabels, codecName, mosScore, specs, type CdrField } from '../../shared/cdr.ts'
import type { callRows } from './journal'

type CsvRow = Awaited<ReturnType<ReturnType<typeof callRows>['execute']>>[number]
const additional = {
  callId: 'Call-ID', callerName: 'Имя A', callerDomain: 'Домен A', calledDomain: 'Домен B',
  sourcePort: 'Порт SIP A', destinationPort: 'Порт SIP B', codecId: 'ID кодека',
  mosA: 'MOS A', mosB: 'MOS B',
}
type Field = CdrField | keyof typeof additional
export const allCsvFields: Field[] = [
  ...cdrFields.filter(key => key !== 'mos'), ...Object.keys(additional) as (keyof typeof additional)[],
]

// Simple CDR has its own CSV layout. Never expand "all" to diagnostic fields.
export function cdrCsvColumns(request:'all'|CdrField[], actions?:NativeActions) {
  if(request!=='all' && request.includes('price') && !actions?.billingPrices) return null
  if(!actions?.simpleCdr) return request
  const allowed=simpleCdrFields.filter(key=>key!=='lastSIPresponseNum' || !actions.connectedOnly)
  allowed.splice(3,0,'payload')
  if(request==='all') return allowed
  return request.every(key=>allowed.includes(key)) ? request : null
}

function title(field: Field, zone: string, t: (key: string) => string) {
  switch (field) {
    case 'calldate': case 'callend': return t(specs[field][0]) + ' (' + zone + ')'
    case 'duration': case 'connect_duration': return t(specs[field][0]) + t(', с')
    default: return t(field in additional ? additional[field as keyof typeof additional] : specs[field as CdrField][0])
  }
}

function quote(input: unknown, excel: boolean, identifier = false) {
  let text = String(input ?? '')
  // Only prefix strictly numeric identifiers. Never build an Excel formula
  // from SIP headers, caller names, phone numbers or other sensor input.
  if (identifier && /^\+?[0-9]+$/.test(text)) {
    if (excel) text = '\t' + text
  } else if (typeof input === 'string') text = csvText(text)
  return '"' + text.replaceAll('"', '""') + '"'
}

export function csvEncoder(columns: 'all' | CdrField[], zone: string, excel: boolean, language: UiLanguage = 'ru',
  rewrite?: (ip:string|null)=>string,prices=false) {
  const t = (key: string) => translate(language, key)
  const fields = columns === 'all' ? allCsvFields.filter(k=>prices||k!=='price') : columns
  const separator = excel ? ';' : ','
  const time = new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
    minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  })
  const mos = (value: number | null) => {
    const score = mosScore(value)
    return score == null ? '' : (score / 10).toFixed(1).replace('.', excel ? ',' : '.')
  }
  function value(row: CsvRow, key: Field) {
    if (rewrite) {
      // SIP identifiers, names, headers and domains often repeat the original IP.
      switch (key) {
        case 'source': case 'destination': return rewrite(row[key])
        case 'caller': case 'called': return /^[+*#0-9-]+$/.test(row[key] ?? '') ? row[key] : ''
        case 'uaA': case 'uaB': case 'sipText': case 'callId':
        case 'callerName': case 'callerDomain': case 'calledDomain': return ''
      }
    }
    switch (key) {
      case 'calldate': case 'callend':
        return row[key] ? time.format(sensorMs(row[key])) : ''
      case 'direction': return row.direction ? t(directionLabels[row.direction]) : ''
      case 'id_sensor': return row.id_sensor
      case 'mosA': return mos(row.a_mos_min_mult10)
      case 'mosB': return mos(row.b_mos_min_mult10)
      case 'mos': return (mos(row.a_mos_min_mult10) || '—') + ' / ' + (mos(row.b_mos_min_mult10) || '—')
      case 'codecId': return row.payload
      case 'payload': return row.payload == null ? '' : codecName(row.payload)
      case 'whohanged': return row.whohanged === 'caller' ? t('Откуда (A)') : row.whohanged === 'callee' ? t('Куда (B)') : row.whohanged
      default: return row[key]
    }
  }
  return {
    header: (excel ? '\uFEFF' : '') + fields.map(key => quote(title(key, zone, t), excel)).join(separator) + '\r\n',
    line: (row: CsvRow) => fields.map(key =>
      quote(value(row, key), excel, key === 'ID' || key === 'caller' || key === 'called')
    ).join(separator) + '\r\n',
  }
}

export async function* csvChunks(rows: AsyncIterable<CsvRow>, encoder: ReturnType<typeof csvEncoder>) {
  let buffer = encoder.header
  for await (const row of rows) {
    buffer += encoder.line(row)
    if (buffer.length >= 32768) {
      yield buffer
      buffer = ''
    }
  }
  if (buffer) yield buffer
}
