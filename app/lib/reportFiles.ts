import { downloadZip } from 'client-zip'
import type { CallKey } from '../../shared/cdrLinks.ts'
import type { NumberMask } from '../../shared/visibility.ts'
import type { CallRecord } from '../utils/cdr.ts'
import { checkWav, wavName } from './callFiles.ts'
import { inspectCapture } from './pcap.ts'
import { reportSections, type ReportSection, type ReportData } from './callReport.ts'

type IpReplacement = { revision: number }
const replacementErrors: Record<number,string> = {
  409: 'Правила замены IP изменились. Обновите список перед скачиванием.',
  415: 'Не удалось заменить IP во всех пакетах. Файл не выдан.',
  422: 'Файл повреждён',
}

// Recheck export access and the exact leg before every preview, including retries.
export async function reportPreview(call: CallKey, selected: ReportSection[], signal: AbortSignal,
                                    progress: (label: string) => void, mask?: NumberMask, request = fetch,
                                    replacement?: IpReplacement) {
  const params = new URLSearchParams({ date: call.calldate, report: '1' })
  const response = await request('/api/calls/' + call.ID + '/record?' + params, { signal })
  if (!response.ok) throw new Error('Report unavailable')
  const record: CallRecord = await response.json()
  if (String(record.ID) !== String(call.ID) || record.calldate !== call.calldate) throw new Error('Unexpected CDR')
  const sections = mask ? selected.filter(key => ['basic','media','quality','legs'].includes(key)) : [...selected]
  const data = await collectReport(call, sections, signal, progress, request, replacement)
  return { ...data, record, sections }
}

export async function collectReport(call: CallKey, sections: ReportSection[], signal: AbortSignal,
                                    progress: (label: string) => void, request = fetch, replacement?: IpReplacement) {
  const data: ReportData = { files: [], warnings: [] }
  const base = '/api/calls/' + call.ID + '/'
  if (sections.includes('pcap') && replacement &&
      (!Number.isSafeInteger(replacement.revision) || replacement.revision < 1)) throw new Error('Invalid IP revision')
  const revision = String(replacement?.revision)
  async function load(path: string, label: string, read: (response: Response) => Promise<void>) {
    signal.throwIfAborted()
    progress(label)
    const params = new URLSearchParams({ date: call.calldate })
    if (path === 'audio') params.set('download', '1')
    const rewrite = path === 'pcap-ip'
    if (rewrite) params.set('revision', revision)
    try {
      const response = await request(base + path + '?' + params, { signal, redirect: 'error' })
      if (response.ok) await read(response)
      else {
        await response.body?.cancel()
        const reason = rewrite && replacementErrors[response.status]
        data.warnings.push({ section: label, message: reason || (response.status === 404 ? 'Нет данных' :
          response.status === 403 ? 'Нет доступа' : 'Не удалось получить данные.') })
      }
    } catch {
      signal.throwIfAborted()
      data.warnings.push({ section: label, message: rewrite ? 'Не удалось проверить PCAP. Вложение пропущено.' : 'Не удалось получить данные.' })
    }
  }

  // Read sensor resources sequentially. Never request media for unchecked attachments.
  if (sections.includes('media')) {
    await load('rtp', 'RTP', async r => { data.rtp = await r.json() })
    await load('rtcp-summary', 'RTCP', async r => { data.rtcp = await r.json() })
  }
  if (sections.includes('legs')) await load('legs', reportSections.legs, async r => {
    data.legs = await r.json()
    if (data.legs?.limited) data.warnings.push({ section: reportSections.legs, message: 'Список ограничен.' })
  })
  for (const key of ['sip', 'quality'] as const) {
    if (!sections.includes(key)) continue
    await load(key, reportSections[key], async r => {
      const result = await r.json()
      data[key] = result
      if (result.limited || result.partial || result.skipped || result.messages?.some((m: { truncated: boolean }) => m.truncated)) {
        data.warnings.push({ section: reportSections[key], message: 'Неполный захват.' })
      }
    })
  }
  if (sections.includes('wav')) await load('audio', 'WAV', async r => {
    const file = await r.blob()
    if (!await checkWav(file)) throw new Error('Invalid WAV')
    data.files.push({ name: wavName(call), input: file })
  })
  const label = replacement ? 'PCAP с заменой IP' : 'PCAP'
  if (sections.includes('pcap')) await load(replacement ? 'pcap-ip' : 'pcap', label, async r => {
    if (replacement && (r.status !== 200 || r.headers.get('x-cdr-ip-revision') !== revision)) {
      await r.body?.cancel()
      throw new Error('Unconfirmed IP replacement')
    }
    const file = await r.blob()
    if (replacement && Number(r.headers.get('content-length')) !== file.size) throw new Error('Incomplete PCAP')
    await inspectCapture(file)
    const missing = r.headers.get('x-cdr-missing')
    if (missing === 'SIP' || missing === 'RTP') data.warnings.push({ section: label,
      message: missing === 'SIP' ? 'Нет файла SIP, остальные пакеты включены' : 'Нет файла RTP, остальные пакеты включены' })
    if (replacement) data.pcapIpRevision = replacement.revision
    data.files.push({ name: wavName(call).replace(/\.wav$/, replacement ? '-ip.pcap' : '.pcap'), input: file })
  })
  signal.throwIfAborted()
  return data
}

export function reportZip(html: string, files: ReportData['files']) {
  return downloadZip([{ name: 'report.html', input: html }, ...files]).blob()
}
