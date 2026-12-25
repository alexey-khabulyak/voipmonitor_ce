import type { LiveCdr } from '../../shared/live.ts'
import type { NumberMask } from '../../shared/visibility.ts'

// Mirror the SQL projection in cdr-mask.ts for Manager rows and REGISTER history.
export function maskedNumber(value: string, mask: NumberMask) {
  if (!value) return ''
  const digits = value.replace(/^\+/, '')
  if (mask === 'hidden' || !/^\d{4,}$/.test(digits)) return '****'
  const length = Math.min(mask === 'last2' ? 2 : 4, digits.length - 2)
  return '****' + digits.slice(-length)
}

// REGISTER matches and completed live calls use the same public CDR fields.
// Match against original values on the server, then project each side independently.
export function relatedCdr({ ID, calldate, caller, called, duration, lastSIPresponseNum }: LiveCdr, mask?: NumberMask): LiveCdr {
  return {
    ID, calldate, duration, lastSIPresponseNum,
    caller: mask && caller ? maskedNumber(caller, mask) : caller,
    called: mask && called ? maskedNumber(called, mask) : called,
  }
}
