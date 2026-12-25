import { collectFiles, type BatchInput, type BatchMessage } from '../lib/callFiles'

const send = (message: BatchMessage) => self.postMessage(message)
self.onmessage = async ({ data }: MessageEvent<BatchInput>) => {
  const controller = new AbortController()
  self.onmessage = () => controller.abort()
  try {
    const file = await collectFiles(data, report => send({ type: 'progress', report }), controller.signal)
    send({ type: 'result', file })
  } catch { send({ type: 'error' }) }
}
