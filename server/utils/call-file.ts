import { sql } from 'kysely'
import { nativeSipGroups } from './native-cdr-groups.ts'
import { nativeHostLabels } from './native-ip-lookup.ts'
import { rtpClock } from '../../shared/rtcp'
import { mediaMetrics } from './media-metrics.ts'
import { isSipOnlyCapture, parseSipCapture, maxSipBytes } from './sip-flow.ts'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { pipeline } from 'node:stream/promises'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { H3Event } from 'h3'

let exportsInProgress = 0
const activeExports=new Map<string,number>()

async function mediaStreams(id: string, date: string, quality: boolean) {
  const rows = await database().selectFrom('cdr_rtp as r')
    .where('r.cdr_ID', '=', sql<string>`cast(${id} as unsigned)`).where('r.calldate', '=', date)
    .where('r.received', '>', 0).$if(quality, qb => qb.where(rtpDirection, 'in', [4, 8]))
    .where('r.saddr', 'is not', null).where('r.daddr', 'is not', null)
    .where('r.sport', 'is not', null).where('r.dport', 'is not', null).where('r.ssrc', 'is not', null)
    .select([rtpDirection.as('direction'), 'r.sport', 'r.dport', 'r.payload', 'r.ssrc',
      sql<string>`inet_ntoa(r.saddr)`.as('source'), sql<string>`inet_ntoa(r.daddr)`.as('destination')])
    .orderBy('r.received', 'desc').limit(129).execute()
  if (rows.length > 128) throw createError({ statusCode: 413 })
  return rows.map(row => ({ ...row, direction: Number(row.direction), clock: rtpClock(row.payload) }))
}

export async function sendCallFile(event: H3Event, kind: 'fax' | 'audio' | 'audio-connected' | 'ogg' | 'ogg-connected' | 'pcap' | 'pcap-sip' | 'sip' | 'rtcp' | 'quality' | `graph-${'S'|'P'|'ALL'}-${'L'|'R'}`, key?: { id: string, date: string },
  collect?: (chunks:AsyncIterable<Buffer>,missing?:string)=>Promise<void>) {
  const { id, date } = key ?? readCallKey(event)
  const query = getQuery(event)
  const identity = event.context.identity
  const sipOnly=!!identity?.nativeActions?.noRtp && (kind==='pcap' || kind==='pcap-sip')
  const token = getHeader(event,'x-cdr-ip-batch')
  if (token !== undefined || (kind === 'pcap' && 'revision' in query)) throw createError({statusCode:400})
  const connected = kind==='audio-connected' || kind==='ogg-connected'
  const ogg = kind==='ogg' || kind==='ogg-connected'
  const audio = kind==='audio' || ogg || connected
  const idField = connected ? await resolveCallIdField(database()) : undefined
  const record = await database().selectFrom('cdr_next as n')
    .innerJoin('cdr as c', join => join.onRef('c.ID','=','n.cdr_ID').onRef('c.calldate','=','n.calldate'))
    .select(['n.calldate',sql<Buffer|null>`cast(n.fbasename as binary)`.as('fbasename'),'c.id_sensor'])
    .$if(identity?.nativeActions?.auditMode===2,q=>q.select(['c.caller','c.called']))
    .$if(connected,q=>q.select(sql.ref<string|null>(idField!).as('callId'))).where('n.cdr_ID','=',sql<string>`cast(${id} as unsigned)`)
    .where('n.calldate','=',date).executeTakeFirst()
  if (event.node.res.destroyed) return
  if (!record?.fbasename?.length) throw createError({ statusCode: 404 })
  if(identity?.provider==='voipmonitor' && (audio || kind==='fax' || kind==='pcap' || sipOnly)) {
    const api=event.path==='/php/api.php'
    const activity=audio ? api?95:query.download==='1'?1:3 : kind==='fax'?4:api?96:2
    const ticket=getHeader(event,'x-audit-batch')
    if(ticket!==undefined) {
      if((activity!==1 && activity!==2) || !takeAuditBatch(ticket,sessionToken(event),activity,id,date))
        throw createError({statusCode:403})
    } else {
      try { await recordNativeActivity(database(),identity,{activity,id,call:record,reason:getHeader(event,'x-audit-reason')}) }
      catch(error) {
        setHeader(event,'x-audit-failed','1')
        throw error
      }
    }
  }
  const stem = spoolStem(record.fbasename)
  const sensor = await archiveSensor(record.id_sensor)
  if (!sensor) throw createError({ statusCode: 503, statusMessage: 'Sensor not configured' })
  const capture = kind === 'pcap' || kind === 'pcap-sip'
  return withSensorExport(event, async (folder, signal) => {
    const endpoint = await mediaEndpoint(managerEndpoint(sensor))
    const download = async (type: 'AUDIO' | 'RTP' | 'SIP') => {
      // Fixed local names keep long SIP identifiers out of subprocess arguments.
      const relative = spoolPath(record.calldate, 'media', type)
      const path = join(folder, relative)
      await mkdir(join(path, '..'), { recursive: true })
      const positions=async()=>{
        try {
          const parts=await sql<{offsetValue:string}>`select cast(pos as char) offsetValue from cdr_tar_part
            where cdr_ID=cast(${id} as unsigned) and calldate=${record.calldate} and type=${type==='SIP'?1:2}
            order by pos limit 129`.execute(database(),{signal})
          return parts.rows.map(row=>row.offsetValue)
        } catch(error) {
          // A stock installation may have no offset table, no calldate in
          // the table, or no SELECT grant for this optional optimization.
          if(![1146,1054,1142,1143].includes((error as {errno:number}).errno)) throw error
          return []
        }
      }
      return fetchSpool(endpoint, record.calldate, stem, type, path, signal,undefined,undefined,positions)
    }
    let missing:string|undefined
    if (kind === 'rtcp' || kind === 'quality') {
      if (kind === 'quality') {
        const streams = await mediaStreams(id, date, true)
        await writeFile(join(folder, 'streams.json'), JSON.stringify(streams), { mode: 0o600 })
      }
      if (!await download('RTP')) throw createError({ statusCode: 404, statusMessage: 'RTP capture missing' })
    } else if (kind === 'sip' || kind==='pcap-sip' || sipOnly) {
      if (!await download('SIP')) throw createError({ statusCode: 404, statusMessage: 'SIP capture missing' })
    } else if (capture || kind==='fax' || connected || !await download('AUDIO')) {
      // A prepared WAV carries no reliable timestamp for the first RTP packet.
      if (connected) {
        if (!record.callId) throw createError({statusCode:404})
        await writeFile(join(folder,'call-id'),record.callId,{mode:0o600,flag:'wx'})
      }
      const sip = await download('SIP')
      const rtp = await download('RTP')
      if (capture ? !sip && !rtp : !sip || !rtp)
        throw createError({ statusCode: 404, statusMessage: 'Recording files missing' })
      if(capture && (!sip || !rtp)) {
        missing=sip?'RTP':'SIP'
        if(!collect) setResponseHeader(event,'X-CDR-Missing',missing)
      }
      if (audio || kind.startsWith('graph-')) {
        // Direction hints are optional. A missing RTP index must not block WAV export.
        const streams = await mediaStreams(id, date, false).catch(() => [])
        if (streams.length) await writeFile(join(folder, 'streams.json'), JSON.stringify(streams), { mode: 0o600 })
      }
    }
    const worker = spawn(process.execPath, [
      'ops/media/main.ts', folder, record.calldate, sipOnly?'pcap-sip':kind, endpoint.host
    ], { signal, stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin' } })
    const closed = once(worker, 'close').then(([code]) => code).catch(() => -1)
    await Promise.race([once(worker.stdout, 'readable'), closed])
    if (!worker.stdout.readableLength) {
      const code = await closed
      if (code === 2) throw createError({ statusCode: 404 })
      if (code === 3) throw createError({ statusCode: 415, statusMessage: 'Unsupported capture format' })
      if (code === 4) throw createError({ statusCode: 422, statusMessage: 'Invalid recording' })
      if (code === 5) throw createError({ statusCode: 413 })
      throw new Error('Export failed')
    }
    if (kind === 'rtcp' || kind === 'quality') {
      // Only metrics, numeric report data and endpoints leave the isolated PCAP reader.
      const limit = (kind === 'quality' ? 4 : 1) * 1024 * 1024
      let text = ''
      for await (const chunk of worker.stdout) {
        text += chunk.toString('ascii')
        if (text.length > limit) throw createError({ statusCode: 413 })
      }
      if (await closed !== 0) throw new Error('RTCP export interrupted')
      return mediaMetrics(kind, JSON.parse(text))
    }
    let checked:Buffer|undefined
    if (kind === 'sip' || sipOnly) {
      const blocks: Buffer[] = []
      let size = 0
      for await (const block of worker.stdout) {
        size += block.length
        if (size > maxSipBytes) throw createError({ statusCode: 413, statusMessage: 'SIP capture too large' })
        blocks.push(block)
      }
      const code = await closed
      if (code !== 0 && code !== 4) throw new Error('SIP export interrupted')
      const data=Buffer.concat(blocks)
      if(!sipOnly) {
        const result = parseSipCapture(data, code === 4, getHeader(event, 'x-ui-language') === 'en' ? 'en' : 'ru',false,true)
        if (!result) throw createError({ statusCode: 422, statusMessage: 'Invalid SIP capture' })
        if (identity?.provider === 'voipmonitor' && !identity.numberMask && !identity.nativeActions?.simpleCdr) {
          const endpoints = new Set(result.messages.flatMap(m => [m.from,m.to]))
          const [lookup,ipGroups] = await Promise.all([
            nativeHostLabels(database(),identity), nativeSipGroups(database(),endpoints),
          ])
          const hostLabels = Object.fromEntries([...endpoints].flatMap(address => {
            const label = lookup?.(record.id_sensor,address)
            return label ? [[address,label]] : []
          }))
          return {...result,hostLabels,ipGroups}
        }
        return result
      }
      if(code!==0 || !isSipOnlyCapture(data)) throw createError({statusCode:422})
      checked=data
    }
    async function* chunks() {
      if(sipOnly) {
        if(!checked) throw new Error('Unverified capture')
        yield checked
        return
      }
      yield* worker.stdout
      if (await closed !== 0) throw new Error('Sensor export interrupted')
    }
    if (collect) return await collect(chunks(),missing)
    if (kind.startsWith('graph-')) throw createError({statusCode:500})
    if (audio) {
      const order = await readFile(join(folder, 'channel-order'), 'utf8').catch(() => '')
      if (order === 'AB' || order === 'BA') setResponseHeader(event, 'X-CDR-Channel-Order', order)
    }
    const disposition = capture || kind==='fax' || query.download === '1' ? 'attachment' : 'inline'
    const filename = 'call-' + id + (capture ? '.pcap' : kind==='fax' ? '.pdf' : ogg ? '.ogg' : '.wav')
    setResponseHeaders(event, {
      'content-type': capture ? 'application/vnd.tcpdump.pcap' : kind==='fax' ? 'application/pdf' : ogg ? 'audio/ogg' : 'audio/wav',
      'content-disposition': disposition + '; filename="' + filename + '"'
    })
    await pipeline(chunks(), event.node.res, { signal })
  })
}

export async function withSensorExport<T>(event: H3Event, run: (folder: string, signal: AbortSignal) => Promise<T>) {
  if (event.node.res.destroyed) return
  const owner=event.context.identity.id
  const active=activeExports.get(owner)??0
  if (exportsInProgress >= 3 || active>=2) throw createError({ statusCode: 429 })

  const controller = new AbortController()
  const abort = () => controller.abort()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(115000)])
  event.node.res.once('close', abort)
  exportsInProgress++
  activeExports.set(owner,active+1)
  let work: string | undefined
  try {
    const folder = await mkdtemp(join(tmpdir(), 'voipui-'))
    work = folder
    return await run(folder, signal)
  } catch (error) {
    if (event.node.res.destroyed) return
    if (isError(error)) throw error
    throw createError({ statusCode: 502, statusMessage: 'Sensor export unavailable' })
  } finally {
    event.node.res.off('close', abort)
    abort()
    exportsInProgress--
    const remaining=(activeExports.get(owner)??1)-1
    if(remaining) activeExports.set(owner,remaining)
    else activeExports.delete(owner)
    if (work) await rm(work, { recursive: true, force: true })
  }
}
