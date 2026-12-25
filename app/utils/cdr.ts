export { codecName } from '../../shared/cdr.ts'
import { mosScore } from '../../shared/cdr.ts'
import type { InternalApi } from 'nitropack/types'

export type CallRecord = InternalApi['/api/calls']['get']['rows'][number]

export function sipClass(code: number | null) {
  if (!code) return ''
  if (code >= 400) return 'failed'
  if (code >= 300) return 'redirect'
  return code >= 200 ? 'answered' : ''
}
export function duration(seconds?: number | null) {
  if (seconds == null) return '—'
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2,'0')).join(':')
}

export function mos(score: number | null, decimal = '.') {
  const value = mosScore(score)
  return value == null ? '—' : (value / 10).toFixed(1).replace('.', decimal)
}
