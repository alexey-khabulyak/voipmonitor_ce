import { analyzeWav } from '../lib/waveform'

self.onmessage = async (event: MessageEvent<Blob>) => {
  const wave = await analyzeWav(event.data).catch(() => null)
  self.postMessage(wave)
}
