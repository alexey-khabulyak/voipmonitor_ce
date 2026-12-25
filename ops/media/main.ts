import { dropMediaPrivileges } from './privileges.ts'
import { createWriteStream, existsSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { blocks, capture, fileChunks, Invalid, mediaPath, merge, Missing, TooLarge, Unsupported } from './capture.ts'
import { readMetrics, type Stream } from './metrics.ts'
import { AddressMap, rewriteFrame } from './rewrite.ts'
import { ChannelOrder, convert } from './audio.ts'
import { audioGraph } from './graph.ts'
import { faxPdf } from './fax.ts'
import { encodeOgg } from './ogg.ts'

// Bound writes to the pipe without allocating the full export.
function* buffered(source: Iterable<Buffer>) {
  let chunks: Buffer[] = [], length = 0
  for (const data of source) {
    chunks.push(data)
    length += data.length
    if (length >= 65536) {
      yield chunks.length === 1 ? data : Buffer.concat(chunks,length)
      chunks = []
      length = 0
    }
  }
  if (length) yield Buffer.concat(chunks,length)
}

async function run(folder: string, date: string, kind: string, sensor: string) {
  if (!isIPv4(sensor) || realpathSync(folder) !== folder) throw new Invalid()
  const path = (type: 'SIP' | 'RTP' | 'AUDIO') => mediaPath(folder,date,type)
  const data = (type: 'SIP' | 'RTP') => blocks(fileChunks(path(type)))
  const metadata = join(folder,'streams.json')
  const streams = (): Stream[] => JSON.parse(readFileSync(metadata,'utf8'))
  const save = (name: string, text: string) => writeFileSync(join(folder,name),text,{ flag:'wx', mode:0o600 })
  const graph = /^graph-(S|P|ALL)-(L|R)$/.exec(kind)
  if (graph) {
    const wav = path('AUDIO')
    const source = existsSync(wav) ? fileChunks(wav) : convert(folder,sensor,data('SIP'),data('RTP'),
      existsSync(metadata)?new ChannelOrder(streams()):undefined)
    process.stdout.write(audioGraph(source,graph[1] as 'S'|'P'|'ALL',graph[2] as 'L'|'R'))
    return
  }
  switch (kind) {
    case 'fax':
      process.stdout.write(faxPdf(data('SIP'),data('RTP')))
      return
    case 'sip': {
      // Normalize cooked captures and nanoseconds before the SIP viewer and
      // registration matcher. Preserve complete frames before a corrupt tail.
      const source=capture(data('SIP'))
      try {
        process.stdout.write(source.header)
        for(const {record} of source.packets) {
          if(!process.stdout.write(record)) await new Promise<void>(resolve=>process.stdout.once('drain',resolve))
        }
      } finally {source.close()}
      return
    }
    case 'quality':
    case 'rtcp': {
      const result = readMetrics(data('RTP'),kind === 'quality' ? streams() : undefined)
      process.stdout.write(JSON.stringify(result))
      return
    }
    case 'pcap-sip':
    case 'pcap':
    case 'pcap-ip': {
      const files = (['SIP','RTP'] as const).filter(type => (kind!=='pcap-sip'||type==='SIP') && existsSync(path(type)))
      if (!files.length) throw new Missing()
      const sources = () => files.map(type => ({ data:data(type), sip:type === 'SIP' }))
      if (kind !== 'pcap-ip') {
        // The first stdout byte commits HTTP 200. Validate the private copies
        // through EOF first. Small merges fit in the existing output buffer.
        const chunks = buffered(merge(sources()))
        const first = chunks.next()
        if (first.done) throw new Missing()
        if (chunks.next().done) {
          process.stdout.write(first.value)
          return
        }
        for (const _ of chunks) { /* validate without staging a second file */ }
        return pipeline(buffered(merge(sources())),process.stdout)
      }
      const policy = JSON.parse(readFileSync(join(folder,'ip-ranges.json'),'utf8'))
      const map = new AddressMap(policy.ranges)
      const outputPath = join(folder,'rewritten.pcap')
      // No bytes on stdout. The parent serves the file only after a successful exit.
      const write = () => pipeline(buffered(merge(sources(),(record,sip) => rewriteFrame(record,sip,map))),
        createWriteStream(outputPath,{ flags:'wx', mode:0o600 }))
      await write()
      // Only replay if a later packet identified a previously preserved version
      // as an address. The same map now knows all hosts in the private capture.
      if (map.prepareReplay()) {
        unlinkSync(outputPath)
        await write()
      }
      if (policy.batch) save('ip-used.json',JSON.stringify(map.batchPairs()))
      return
    }
    case 'audio':
    case 'audio-connected':
    case 'ogg':
    case 'ogg-connected': {
      const connected = kind.endsWith('-connected')
      const wav = path('AUDIO')
      const ready = !connected && existsSync(wav)
      const order = !ready && existsSync(metadata) ? new ChannelOrder(streams()) : undefined
      const callId = connected ? readFileSync(join(folder,'call-id'),'utf8') : undefined
      const output = ready ? fileChunks(wav) : convert(folder,sensor,data('SIP'),data('RTP'),order,undefined,callId)
      if (kind.startsWith('ogg')) {
        const path = join(folder,'recording.ogg')
        await encodeOgg(output,path)
        if (order) save('channel-order',order.result())
        return pipeline(fileChunks(path),process.stdout)
      }
      const header = output.next()
      if (header.done || header.value.toString('latin1',0,4)!=='RIFF') throw new Invalid()
      if (order) save('channel-order',order.result())
      process.stdout.write(header.value)
      return pipeline(output,process.stdout)
    }
    default: throw new Invalid()
  }
}

try {
  const [folder,date,kind,sensor] = process.argv.slice(2)
  if (!folder || !date || !kind || !sensor || process.argv.length !== 6) throw new Invalid()
  dropMediaPrivileges(folder)
  await run(folder,date,kind,sensor)
} catch (error) {
  const code = (error as NodeJS.ErrnoException)?.code
  if (error instanceof Missing || code === 'ENOENT') process.exitCode = 2
  else if (error instanceof Unsupported) process.exitCode = 3
  else if (error instanceof TooLarge) process.exitCode = 5
  else if (error instanceof Invalid || error instanceof TypeError || error instanceof SyntaxError ||
    error instanceof RangeError || code) process.exitCode = 4
  else process.exitCode = 1
}
