import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeWav, audioTime, skipTarget } from '../app/lib/waveform.ts'

import { pcm } from './media-fixtures.ts'

test('waveform preserves separate peaks, padded RIFF chunks, silence margins and speech on either side', async () => {
  const result = await analyzeWav(new Blob([pcm(40, 2, (time, side) =>
    side === 0 ? (time < 10 ? -32768 : 0) : (time >= 12 && time < 38 ? 912 : 6))]))
  assert.ok(result)
  assert.equal(result.seconds, 40)
  assert.deepEqual(result.peaks.map(p => p[0]), [32768, 6])
  assert.deepEqual(result.peaks.map(p => p[3500]), [0, 912])
  assert.deepEqual(result.gaps, [{ start: 10.12, end: 11.88 }, { start: 38.12, end: 39.88 }])
  assert.equal(skipTarget(result.gaps, 39), 39.88)
  assert.equal(skipTarget(result.gaps, 10.13), 11.88)
  for (const t of [9, 10, 11.88, 14, 33, 38, 39.87, 40]) assert.equal(skipTarget(result.gaps, t), null)
})

test('mono analysis ignores short pauses, a silent track and empty or unsupported WAV files', async () => {
  const wave = await analyzeWav(new Blob([pcm(1, 1, t => t < 0.7 ? 0 : 1000)]))
  assert.equal(wave?.peaks.length, 1)
  assert.deepEqual(wave?.gaps, [])
  assert.deepEqual((await analyzeWav(new Blob([pcm(2)])))?.gaps, [])
  const bad = pcm(1)
  bad.writeUInt16LE(3, 32)
  for (const bytes of [bad, pcm(1).subarray(0, 44), pcm(0), pcm(1, 3), Buffer.alloc(0)])
    assert.equal(await analyzeWav(new Blob([bytes])), null)
  assert.equal(audioTime(3601.1), '1:00:01')
  assert.equal(audioTime(6.7), '00:06')
})
