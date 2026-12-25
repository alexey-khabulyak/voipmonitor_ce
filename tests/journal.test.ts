import test from 'node:test'
import assert from 'node:assert/strict'
import { ref } from 'vue'
import { journalResult } from '../app/composables/useJournal.ts'

test('only the same journal query may reuse rows during a poll or after a failure', () => {
  const data = ref<string[]>(['old'])
  const key = ref('first')
  const rows = journalResult(data, key)
  assert.deepEqual(rows.value, ['old'])
  key.value = 'second'
  assert.equal(rows.value, null)
  data.value = undefined
  assert.equal(rows.value, null)
  data.value = ['new']
  data.value = undefined
  assert.deepEqual(rows.value, ['new'])
  key.value = 'third'
  assert.equal(rows.value, null)
})
