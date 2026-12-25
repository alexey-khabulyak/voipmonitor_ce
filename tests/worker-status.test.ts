import test from 'node:test'
import assert from 'node:assert/strict'
import { workerStatus } from '../server/utils/worker-status.ts'

test('registration, message and SS7 captures report worker failures like the call card', () => {
  assert.deepEqual([2, 3, 4, 5].map(workerStatus), [404, 415, 422, 413])
  for (const other of [0, 1, 6, null, undefined, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', 'ABORT_ERR']) assert.equal(workerStatus(other), undefined)
})
