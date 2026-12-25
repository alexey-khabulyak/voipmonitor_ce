import { validCallDate } from '../../shared/callDate.ts'
import { downloadZip } from 'client-zip'
import { batchWavName, validBatchFormat, type BatchCall } from '../../shared/batchFormat.ts'
import type { CallKey } from '../../shared/cdrLinks.ts'
import { inspectCapture, mergeCaptures, type Capture } from './pcap.ts'

export type FileKind = 'audio' | 'pcap'
export type BatchInput = { auditTicket?:string } & ({kind:'audio',keys:BatchCall[]} | {kind:'pcap',keys:CallKey[]} | {kind:'pcap-ip',revision:number,keys:CallKey[]})
export type FileIssue = { key: CallKey, reason: string, partial: boolean }
export type BatchReport = { done: number, included: number, packets: number, issue?: FileIssue }
export type BatchMessage =
  | { type: 'progress', report: BatchReport }
  | { type: 'result', file?: Blob }
  | { type: 'error' }

const problems: Record<number, string> = {
  403: 'Нет доступа', 404: 'Файлы не найдены', 415: 'Формат не поддерживается',
  422: 'Файл повреждён', 429: 'Сервер занят', 502: 'Нет связи с сенсором', 503: 'Сенсор недоступен',
}
const batchProblems: Record<number,string> = {
  409:'Правила изменились или время выгрузки истекло. Обновите список правил.',
  413:'Слишком большой объём данных. Выберите меньше звонков.',
  415:'Не удалось заменить IP во всех пакетах. Файл не выдан.',
}

export function wavName(key: CallKey) {
  return 'cdr-' + key.ID + '-' + key.calldate.replace(/[-:]/g, '').replace(' ', '-') + 'Z.wav'
}

export async function checkWav(file: Blob) {
  if (file.size < 44) return false
  const head = new DataView(await file.slice(0, 12).arrayBuffer())
  return head.getUint32(0) === 0x52494646 && head.getUint32(8) === 0x57415645 &&
    head.getUint32(4, true) + 8 === file.size
}

export async function collectFiles(input: BatchInput, progress: (value: BatchReport) => void,
                                   signal: AbortSignal, request = fetch) {
  const {kind,keys} = input
  const protectedPcap = kind === 'pcap-ip'
  if (protectedPcap && (!Number.isSafeInteger(input.revision) || input.revision < 1))
    throw new Error('Invalid IP revision')
  const revision = protectedPcap ? String(input.revision) : ''
  const calls = new Map<string, CallKey>()
  const used = new Set<string>()
  let format = ''
  if (kind==='audio') {
    // One snapshot for the entire archive, even if an administrator edits it mid-download.
    const response=await request('/api/calls/batch-format',{signal,redirect:'error'})
    if (!response.ok) throw new Error('Batch settings unavailable')
    const settings=await response.json()
    if (!validBatchFormat(settings?.format)) throw new Error('Invalid batch format')
    format=settings.format
  }
  for (const key of keys) {
    if (!/^[1-9]\d{0,19}$/.test(key.ID) || !validCallDate(key.calldate))
      throw new Error('Invalid key')
    calls.set(key.ID + '/' + key.calldate, key)
  }
  const wav: { name: string, input: Blob }[] = []
  const captures: Capture[] = []
  let done = 0, packets = 0
  let token = 'start:'+calls.size
  for (const key of calls.values()) {
    signal.throwIfAborted()
    const params = new URLSearchParams({ date: key.calldate })
    if (kind === 'audio') params.set('download', '1')
    if (protectedPcap) params.set('revision',revision)
    let issue: FileIssue | undefined
    try {
      const response = await request('/api/calls/' + key.ID + '/' + kind + '?' + params, {
        signal,redirect:'error',headers:protectedPcap ? {'x-cdr-ip-batch':token} :
          input.auditTicket ? {'x-audit-batch':input.auditTicket} : undefined,
      })
      if (!response.ok) {
        const reason = (protectedPcap && batchProblems[response.status]) || problems[response.status] || 'Ошибка получения файла'
        issue = { key, reason, partial: false }
        await response.body?.cancel()
      } else {
        if (protectedPcap) {
          const next = response.headers.get('x-cdr-ip-batch')
          if (response.status !== 200 || response.headers.get('x-cdr-ip-revision') !== revision ||
              !next || (done+1 === calls.size ? next !== 'done' : !/^[a-f0-9-]{36}$/.test(next))) {
            await response.body?.cancel()
            throw new Error('Unconfirmed IP replacement')
          }
          token = next
        }
        const file = await response.blob()
        signal.throwIfAborted()
        if (protectedPcap && Number(response.headers.get('content-length')) !== file.size)
          throw new Error('Incomplete protected PCAP')
        if (kind === 'audio') {
          if (await checkWav(file)) wav.push({ name:batchWavName(format,key as BatchCall,used), input: file })
          else issue = { key, reason: 'Повреждённый WAV', partial: false }
        } else {
          try {
            const capture = await inspectCapture(file)
            captures.push(capture)
            packets += capture.count
            const missing = response.headers.get('x-cdr-missing')
            if (missing === 'SIP' || missing === 'RTP')
              issue = { key, reason: missing === 'SIP' ? 'Нет файла SIP, остальные пакеты включены' : 'Нет файла RTP, остальные пакеты включены', partial: true }
          } catch { issue = { key, reason: 'Пустой или повреждённый PCAP', partial: false } }
        }
      }
    } catch {
      signal.throwIfAborted()
      issue = { key, reason: 'Загрузка прервана', partial: false }
    }
    progress({ done: ++done, included: wav.length + captures.length, packets, issue })
    signal.throwIfAborted()
    // Missing SIP or RTP is explicitly reported by a successful conversion.
    // A failed conversion, however, must discard all preceding files.
    if (protectedPcap && issue && !issue.partial) return
  }
  signal.throwIfAborted()
  if (captures.length) {
    const file = await mergeCaptures(captures)
    signal.throwIfAborted()
    return file
  }
  if (wav.length) return downloadZip(wav).blob()
}
