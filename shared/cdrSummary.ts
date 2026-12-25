import { codecName, directionLabels, type CallDirection } from './cdr.ts'

export const dimensions = ['summarySip', 'summaryCodec', 'summaryIpA', 'summaryIpB', 'summaryGroupA', 'summaryGroupB'] as const
export type Dimension = typeof dimensions[number]
export const summaryLabels = {
  summarySip: 'Ответ SIP', summaryCodec: 'Кодек CDR',
  summaryIpA: 'SIP IP A', summaryIpB: 'SIP IP B', summaryGroupA: 'Группа A', summaryGroupB: 'Группа B',
} satisfies Record<Dimension, string>

export function isGroupDimension(key: string): key is 'summaryGroupA' | 'summaryGroupB' {
  return key === 'summaryGroupA' || key === 'summaryGroupB'
}

// Preserve existing drill-down links and distinguish groups literally named "other" or "missing".
export function summaryGroupKey(name: string) {
  return /^(?:other$|missing$|!)/i.test(name) ? '!' + name : name
}

export function summaryValue(key: string, value: string, t = (text: string) => text) {
  if (key==='callDirection' && Object.hasOwn(directionLabels,value)) return t(directionLabels[value as CallDirection])
  if (!Object.hasOwn(summaryLabels, key)) return value
  if (isGroupDimension(key) && value.startsWith('!')) return value.slice(1)
  if (value === 'missing') return t('Нет данных')
  if (key === 'summaryCodec') return codecName(Number(value))
  return value === 'other' ? t('Без группы') : value
}
