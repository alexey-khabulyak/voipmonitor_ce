import assert from 'node:assert/strict'
import test from 'node:test'
import { cdrStatistics } from '../server/utils/cdr-statistics.ts'

function bin(code: number | null, talk: number | null = null, pdd: number | null = null, weight = 1) {
  return { code, bucket: code, talk, pdd, weight }
}

test('CDR rates use all attempts, connected calls and non-redirects respectively', async () => {
  const { total, rows } = (await cdrStatistics([
    bin(200, 60, 2), bin(200, 0, 0), bin(486, null, 4), bin(487), bin(503),
    bin(302), bin(401), bin(407), bin(null), bin(0),
  ], 'summarySip'))!
  assert.deepEqual(total, {
    value: '', calls: 10, answered: 2, minutes: 1, asr: 20, acd: 30, pdd: 2,
    ner: 70, seer: 300 / 9, network: 7, eligible: 9, established: 3, delays: 3,
    talk50: 0, talk90: 60, talk95: 60, pdd50: 2, pdd90: 4, pdd95: 4,
  })
  const group = (value: string) => rows.find(r => r.value === value)!
  assert.equal(group('302').seer, null)
  assert.equal(group('487').ner, 100)
  assert.equal(group('487').seer, 0)
  assert.equal(group('486').seer, 100)
  assert.equal(group('503').ner, 0)
  assert.equal(group('missing').pdd, null)
  assert.equal(group('0').acd, null)
  assert.equal(group('0').minutes, 0)
  assert.equal(group('0').talk95, null)
})

test('SIP code and connection are independent, including 6xx and missing durations', async () => {
  const { total } = (await cdrStatistics([bin(200), bin(500, 10), bin(480), bin(600), bin(603),
    bin(604), bin(607), bin(608), bin(606)], 'summarySip'))!
  assert.equal(total.answered, 1)
  assert.equal(total.network, 8)
  assert.equal(total.established, 4)
  assert.equal(total.acd, 10)
})

test('percentiles use weighted nearest rank before rounding and totals use raw samples', async () => {
  const { total } = (await cdrStatistics([bin(200, 0, 0, 10), bin(200, 1, 0, 8), bin(200, 2, 1),
    bin(200, 50, 2), bin(503, null, null, 100)], 'summarySip'))!
  assert.deepEqual([total.talk50, total.talk90, total.talk95], [0, 1, 2])
  assert.deepEqual([total.pdd50, total.pdd90, total.pdd95], [0, 0, 1])
  assert.equal(total.asr, 2000 / 120)
  assert.equal(total.acd, 3)
  assert.equal(total.pdd, 0.15)
})

test('empty samples have no rates and oversized reports never return partial totals', async () => {
  const { total, rows } = (await cdrStatistics([], 'summarySip'))!
  assert.equal(total.asr, null)
  assert.equal(total.ner, null)
  assert.equal(total.seer, null)
  assert.deepEqual(rows, [])
  assert.equal((await cdrStatistics(Array(100001).fill(bin(200)), 'summarySip'))?.total.calls, 100001)
  assert.equal(await cdrStatistics(Array.from({ length: 5001 }, (_, i) => bin(i)), 'summaryIpA'), null)
})

test('group overflow does not ask the database for another row', async () => {
  function* many() {
    for (let i = 0; i <= 5000; i++) yield bin(i)
    assert.fail('read past overflow')
  }
  assert.equal(await cdrStatistics(many(), 'summaryIpA'), null)
})
