export interface Gap { start: number, end: number }
export interface Waveform {
  peaks: Uint16Array[]
  gaps: Gap[]
  seconds: number
}

export function audioTime(value: number) {
  const s = Math.floor(Math.max(0, value))
  const pad = (n: number) => String(n).padStart(2, '0')
  return (s >= 3600 ? Math.floor(s / 3600) + ':' : '') + pad(Math.floor(s / 60) % 60) + ':' + pad(s % 60)
}

// Seek and rate changes can move backwards or past multiple gaps.
export function skipTarget(gaps: Gap[], time: number) {
  let lo = 0, hi = gaps.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (gaps[mid]!.end <= time) lo = mid + 1
    else hi = mid
  }
  const gap = gaps[lo]
  return gap && gap.start <= time && time + 0.04 < gap.end ? gap.end : null
}

// Walk RIFF chunks, including optional padded chunks before the PCM samples.
// Other encodings can still be played by the native audio element.
export async function analyzeWav(blob: Blob): Promise<Waveform | null> {
  const view = async (offset: number, size: number) => new DataView(await blob.slice(offset, offset + size).arrayBuffer())
  if (blob.size < 44) return null
  const head = await view(0, 12)
  const limit = head.getUint32(4, true) + 8
  if (limit > blob.size || head.getUint32(0) !== 0x52494646 || head.getUint32(8) !== 0x57415645) return null
  let rate = 0, channels = 0, start = 0, size = 0
  for (let offset = 12, count = 0; offset + 8 <= limit && count < 256; count++) {
    const chunk = await view(offset, 8)
    const type = chunk.getUint32(0), length = chunk.getUint32(4, true)
    offset += 8
    if (offset + length > limit) return null
    if (type === 0x666d7420) {
      if (length < 16) return null
      const fmt = await view(offset, 16)
      channels = fmt.getUint16(2, true)
      rate = fmt.getUint32(4, true)
      if (fmt.getUint16(0, true) !== 1 || fmt.getUint16(14, true) !== 16 ||
          (channels !== 1 && channels !== 2) || fmt.getUint16(12, true) !== channels * 2 ||
          rate < 1000 || rate > 192000) return null
    } else if (type === 0x64617461) {
      start = offset
      size = length
      break
    }
    offset += length + (length & 1)
  }
  const frames = size / (2 * channels)
  if (!channels || !frames || !Number.isInteger(frames) || frames > rate * 4 * 3600) return null
  const step = Math.max(1, Math.min(Math.round(rate / 100), Math.ceil(frames / 2048)))
  const bins = Math.ceil(frames / step)
  const peaks = Array.from({ length: channels }, () => new Uint16Array(bins))
  // Keep the working set independent of the full PCM size.
  const block = Math.max(1, Math.floor(262144 / step)) * step
  for (let first = 0; first < frames; first += block) {
    const count = Math.min(frames - first, block)
    const pcm = await view(start + first * channels * 2, count * channels * 2)
    for (let i = 0; i < count; i += step) {
      const stop = Math.min(i + step, count)
      for (let side = 0; side < channels; side++) {
        let peak = 0
        for (let j = i; j < stop; j++)
          peak = Math.max(peak, Math.abs(pcm.getInt16((j * channels + side) * 2, true)))
        peaks[side]![(first + i) / step] = peak
      }
    }
  }
  const gaps: Gap[] = []
  let quiet = 0
  // About -48 dBFS on every channel for at least 0.8 s. Leave speech margins.
  for (let i = 0; i <= bins; i++) {
    if (i < bins && peaks[0]![i]! < 130 && (peaks[1]?.[i] ?? 0) < 130) continue
    const from = quiet * step / rate, to = Math.min(i * step, frames) / rate
    if (to - from >= 0.8 && (quiet !== 0 || i !== bins)) gaps.push({ start: from + 0.12, end: to - 0.12 })
    quiet = i + 1
  }
  return { peaks, gaps, seconds: frames / rate }
}
