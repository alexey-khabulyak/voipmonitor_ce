import assert from 'node:assert/strict'
import test from 'node:test'
import { callFilters, sqlDate } from '../server/utils/filters.ts'

test('default period and valid number', () => {
  assert.deepEqual(callFilters.parse({ number: ' +7999 ' }), { number: '+7999', page: 1, hours: 24, sip: 'all', sort: 'calldate', dir: 'desc', size: 25 })
})
test('reject invalid periods, SQL wildcards, excessive offsets and bad SIP codes', () => {
  for (const input of [{ hours: 0 }, { number: '%' }, { number: '_' }, { page: 10001 }, { sip: '9' }])
    assert.equal(callFilters.safeParse(input).success, false)
})
test('sensor timestamps use UTC', () => {
  assert.equal(sqlDate(new Date('2026-12-17T01:00:00+03:00')), '2026-12-16 22:00:00')
})
test('CDR accepts only ordered pairs of UTC seconds and known sort and paging values', () => {
  const from = '2026-12-17T07:04:33Z', to = '2026-12-17T07:04:34Z'
  const result = callFilters.parse({ from, to, sort: 'uaA', dir: 'asc', size: '1' })
  assert.equal(result.size, 1)
  assert.equal(result.hours, undefined)
  for (const bad of [{from}, {to}, {from, to: from}, {from: to, to: from}, {from, to, hours: 24},
    {from: from.slice(0, -1), to}, {from: '2026-02-29T00:00:00Z', to}, {size: '2'}, {size: 101},
    {dir: 'reverse'}, {sort: 'cdr.ID'}, {sort: 'constructor'}, {sort: ['caller','called']}])
    assert.equal(callFilters.safeParse(bad).success, false)
})
