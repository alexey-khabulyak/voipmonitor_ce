import assert from 'node:assert/strict'
import test from 'node:test'
import { wallTime, utcInstant } from '../app/utils/time.ts'

test('CDR time does not depend on the browser time zone', () => {
  const date = '2026-12-17T07:04:33Z'
  assert.equal(wallTime(Date.parse(date), 'Europe/Moscow'), '2026-12-17T10:04:33')
  assert.equal(utcInstant('2026-12-17T10:04:33', 'Europe/Moscow'), date)
  assert.equal(utcInstant('2026-12-17T00:01', 'Asia/Kathmandu'), '2026-12-16T18:16:00Z')
  assert.throws(() => utcInstant('2026-02-29T12:00', 'UTC'))
})
test('reject missing and ambiguous wall times during DST transitions', () => {
  assert.throws(() => utcInstant('2026-03-29T02:30', 'Europe/Berlin'), /нет/)
  assert.throws(() => utcInstant('2026-10-25T02:30', 'Europe/Berlin'), /повторяется/)
})
