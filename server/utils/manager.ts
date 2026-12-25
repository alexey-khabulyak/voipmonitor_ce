import { validCallDate } from '../../shared/callDate.ts'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { createConnection } from 'node:net'
import { pipeline } from 'node:stream/promises'
import { once } from 'node:events'
import { createWriteStream } from 'node:fs'
import { unlink } from 'node:fs/promises'

type Credentials = { key: string, iv: string }
export type Endpoint = { host: string, port: number } & (Credentials | {credentials:()=>Promise<Credentials>})
const cipher = 'aes-128-cbc'
const end = Buffer.from(':sea')
const prefix = Buffer.from('aes:')
const list = 'listregisters {"zip":"no","states":"OK,UnknownMessageOK","sort_field":"calldate","sort_dir":"desc"}'

// One command per connection. The sensor frames requests with :sea and replies with EOF.
async function* exchange(endpoint: Endpoint, command: string, limit: number, timeout: number, signal?: AbortSignal, idle = false) {
  const pair = 'credentials' in endpoint ? await endpoint.credentials() : endpoint
  const key = Buffer.from(pair.key, 'base64')
  const iv = Buffer.from(pair.iv, 'base64')
  const enc = createCipheriv(cipher, key, iv)
  const dec = createDecipheriv(cipher, key, iv)
  const encrypted = Buffer.concat([enc.update(command), enc.final()])
  if (encrypted.includes(end)) throw new Error('Invalid manager framing')
  const socket = createConnection({ host: endpoint.host, port: endpoint.port, family:4, signal })
  const timer = setTimeout(() => socket.destroy(new Error('Manager timeout')), timeout)
  try {
    socket.write(Buffer.concat([Buffer.from(cipher + ':'), encrypted, end]))
    let header = 0
    let size = 0
    for await (let chunk of socket as AsyncIterable<Buffer>) {
      const n = Math.min(prefix.length - header, chunk.length)
      if (!chunk.subarray(0,n).equals(prefix.subarray(header, header+n))) throw new Error('Encrypted reply required')
      header += n
      chunk = chunk.subarray(n)
      size += chunk.length
      // A large capture over a slow link is healthy while bytes keep arriving.
      if (idle) timer.refresh()
      if (size > limit + 16) throw new Error('Oversized manager reply')
      if (chunk.length) yield dec.update(chunk)
    }
    // These Manager commands acknowledge successful writes by closing without a body.
    if (/^(listen_stop|startlivesniffer|stoplivesniffer|pausecall|unpausecall) /.test(command) && socket.readableEnded && !header && !size) return
    // A missing TAR member has no payload. Require the separate encrypted
    // completion status below before treating it as absent.
    if (command.startsWith('getfile_in_tar ') && socket.readableEnded && !header && !size) return
    if (!socket.readableEnded || header !== prefix.length || !size) throw new Error('Incomplete reply')
    yield dec.final()
  } finally {
    clearTimeout(timer)
    socket.destroy()
  }
}

export function reloadCaptureRules(endpoint:Endpoint) {
  return acknowledgedReload(endpoint, 'reload')
}

export function refreshCustomHeaders(endpoint:Endpoint) {
  return acknowledgedReload(endpoint, 'custom_headers_refresh')
}

export function reloadBilling(endpoint:Endpoint) {
  return acknowledgedReload(endpoint,'billing_refresh')
}

async function acknowledgedReload(endpoint:Endpoint, command:'reload'|'custom_headers_refresh'|'billing_refresh') {
  const chunks:Buffer[] = []
  for await (const part of exchange(endpoint,command,256,8000)) chunks.push(part)
  if (Buffer.concat(chunks).toString().trim() !== 'reload ok') throw new Error('Reload not acknowledged')
}

export function managerRegisters(endpoint:Endpoint) {
  return exchange(endpoint,list,32*1024*1024,5000,AbortSignal.timeout(30000),true)
}

export async function managerText(endpoint: Endpoint, action: 'getversion' | 'listcalls', signal?: AbortSignal) {
  const version = action === 'getversion'
  const chunks = []
  const command = version ? 'getversion' : 'listcalls {"zip":"no"}'
  for await (const data of exchange(endpoint, command, version ? 256 : 8*1024*1024, 5000, signal))
    chunks.push(data)
  const result = Buffer.concat(chunks).toString().trim()
  if (version && !/^\d+(?:\.\d+){1,3}[-a-zA-Z0-9._]*$/.test(result)) throw new Error('Invalid version')
  return result
}

export async function managerMetrics(endpoint:Endpoint) {
  const command='sniffer_stat values_by_varname'
  const chunks=[]
  for await (const part of exchange(endpoint,command,256*1024,3500)) chunks.push(part)
  return Buffer.concat(chunks).toString()
}

export async function managerCallInfo(endpoint:Endpoint, reference:string, signal:AbortSignal) {
  if (!/^(?:0x[0-9a-f]{1,16}|[1-9][0-9]{0,19})$/i.test(reference)) throw new Error('Invalid call reference')
  const command = 'active_call_info ' + JSON.stringify({ zip:'no', callreference:reference })
  const chunks:Buffer[] = []
  for await (const part of exchange(endpoint,command,2*1024*1024,4500,signal)) chunks.push(part)
  return Buffer.concat(chunks).toString().trim()
}

// Mgmt_pausecall and Mgmt_unpausecall accept hexadecimal references only.
// Do not retry on transport failure: the sensor may already have applied it.
export async function managerRecording(endpoint:Endpoint,command:'pausecall'|'unpausecall',reference:string) {
  if ((command!=='pausecall' && command!=='unpausecall') || !/^(?:0x[0-9a-f]{1,16}|[1-9][0-9]{0,19})$/i.test(reference))
    throw new Error('Invalid recording command')
  const id=BigInt(reference)
  if (id<=0 || id>BigInt('18446744073709551615')) throw new Error('Invalid call reference')
  const reply:Buffer[]=[]
  for await (const chunk of exchange(endpoint,command+' 0x'+id.toString(16),256,3500)) reply.push(chunk)
  const result=Buffer.concat(reply).toString().trim()
  if (result==='Call id not found') return false
  if (result) throw new Error('Unexpected recording response')
  return true
}

export async function managerAudio(endpoint:Endpoint, action:'listen' | 'readaudio' | 'listen_stop',
  reference:string, client:string, signal?:AbortSignal) {
  if (!/^(?:0x[0-9a-f]{1,16}|[1-9][0-9]{0,19})$/i.test(reference) || !/^[0-9a-f]{16}$/.test(client))
    throw new Error('Invalid audio session')
  const id = BigInt(reference)
  if (id <= BigInt(0) || id > BigInt('18446744073709551615')) throw new Error('Invalid reference')
  const chunks:Buffer[] = []
  for await (const part of exchange(endpoint,action+' '+id+' '+client,65536,2500,signal)) chunks.push(part)
  return Buffer.concat(chunks)
}

export async function managerCaptureTime(endpoint:Endpoint) {
  const chunks:Buffer[] = []
  for await (const part of exchange(endpoint,'sql_time_information',512,2500)) chunks.push(part)
  const match = /^[^,]+,(-?\d+),(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)$/.exec(Buffer.concat(chunks).toString().trim())
  if (!match) throw new Error('Invalid sensor clock')
  const ms = Date.parse(match[2]!.replace(' ','T')+'Z') - Number(match[1])*1000
  if (!Number.isSafeInteger(ms)) throw new Error('Invalid sensor timestamp')
  return ms
}

export async function managerSniffer(endpoint:Endpoint, action:'startlivesniffer'|'stoplivesniffer'|'getlivesniffer',
  uid:number, options?: Record<string,number|string>) {
  if (!Number.isInteger(uid) || uid < 1 || uid > 2147483647) throw new Error('Invalid capture UID')
  const argument = action === 'startlivesniffer' ? JSON.stringify({ ...options, uid }) : String(uid)
  const chunks:Buffer[] = []
  for await (const part of exchange(endpoint,action + ' ' + argument,8192,2500)) chunks.push(part)
  return Buffer.concat(chunks).toString().trim()
}

type SpoolKind = 'SIP' | 'RTP' | 'AUDIO' | 'REG' | 'SS7'

// The database keeps the raw Call-ID. The sensor names spool files after replacing every byte
// except letters, digits and : - . @ with an underscore (prepare_string_to_filename).
export function spoolStem(name: Buffer | string) {
  // One code unit per stored byte, irrespective of the MySQL column charset.
  const bytes = typeof name === 'string' ? Buffer.from(name) : name
  return bytes.toString('latin1').replace(/[^A-Za-z0-9:@.-]/g, '_')
}

export function spoolPath(date: string, stem: string, kind: SpoolKind) {
  if (kind === 'SS7' && !/^[1-9]\d{15}-\d{1,10}-\d{1,10}-\d{1,10}-\d{0,40}-\d{0,40}$/.test(stem)) throw new Error('Invalid SS7 name')
  if (kind === 'REG' && !/^[1-9]\d{15}$/.test(stem)) throw new Error('Invalid REGISTER name')
  if (!validCallDate(date) || !/^[a-zA-Z0-9_@.:-]{1,255}$/.test(stem)
    || stem === '.' || stem === '..') throw new Error('Invalid spool name')
  return [date.slice(0,10), date.slice(11,13), date.slice(14,16), kind, stem + (kind === 'AUDIO' ? '.wav' : '.pcap')].join('/')
}

// A minute can contain many unrelated calls. Ask Manager for exactly one
// member, never transfer a whole archive or accept a path from the response.
async function archiveText(endpoint:Endpoint, command:string, signal:AbortSignal) {
  const chunks:Buffer[] = []
  for await (const part of exchange(endpoint,command,8192,5000,signal)) chunks.push(part)
  return Buffer.concat(chunks).toString().trim()
}

async function minuteArchives(endpoint:Endpoint, date:string, kind:SpoolKind, signal:AbortSignal) {
  // REGISTER, MESSAGE, SIP history and SS7 share the SIP tar queue.
  const queue = kind==='RTP' ? 'RTP' : 'SIP'
  const day=date.slice(0,10), hour=date.slice(11,13), minute=date.slice(14,16)
  const base = [day,hour,minute,queue,queue.toLowerCase()+'_'+[day,hour,minute].join('-')+'.tar'].join('/')
  const names = ['', '.zst', '.gz', '.xz'].map(ext=>base+ext)
  const answer = await archiveText(endpoint,'file_exists '+names.join('|'),signal)
  if (answer==='not_exists') return []
  const [status,...rows]=answer.split('\n')
  if (status!=='ok' || !rows.length) throw Error('Archive lookup failed')
  const found = new Set<string>()
  for (const entry of rows.flatMap(line=>line.split(';'))) {
    // file_exists can also list up to five older, numbered archives.
    const [path,size,...rest]=entry.split(':')
    if (!path || !size || rest.length || !/^\d+$/.test(size) || !names.includes(path.replace(/\.[1-5]$/,'')))
      throw Error('Unexpected archive listing')
    if (size!=='0') found.add(path)
  }
  return [...found]
}

function archiveMember(stem:string) {
  const name=stem+'.pcap'
  // Match Tar::get_hashcomb_long_filename exactly. Passing an overlong
  // name to older Managers can also match a shorter prefix in the same tar.
  return name.length<=92 ? name : name.slice(0,54)+'_hash_'+createHash('md5').update(name.slice(54)).digest('hex')
}

// The Manager parses signed 64-bit decimal offsets. A truncated list could
// silently skip parts. Fall back to the full member scan on any ambiguity.
export function archiveOffsets(rows:readonly string[]) {
  if(!rows.length || rows.length>128) return 'x'
  let last=BigInt(-1)
  for(const value of rows) {
    if(!/^(0|[1-9]\d{0,18})$/.test(value)) return 'x'
    const position=BigInt(value)
    if(position<=last || position>BigInt('9223372036854775807')) return 'x'
    last=position
  }
  return rows.join(',')
}

export async function fetchSpool(endpoint: Endpoint, date: string, stem: string, kind: SpoolKind,
  destination: string, signal: AbortSignal, limit = (kind === 'REG' ? 8 : 512)*1024*1024, stall = 60000,
  positions?:()=>Promise<string[]>) {
  const path = spoolPath(date, stem, kind)
  async function download(archive?:string,offsets='x') {
    const member = archive ? archive+' '+archiveMember(stem)+' '+randomBytes(16).toString('hex') : ''
    const command = archive ? 'getfile_in_tar '+member+' 0 cdr '+offsets : 'getfile '+path
    let missing = false
    async function* validated() {
      let head = Buffer.alloc(0)
      let checked = false, size = 0
      for await (const part of exchange(endpoint,command,limit,stall,signal,true)) {
        size += part.length
        if (size>limit) throw Error('Oversized manager reply')
        if (checked) {
          if (!missing) yield part
          continue
        }
        head = Buffer.concat([head,part])
        // An empty PCAP still has a 24-byte header.
        if (head.length < 24) continue
        checked = true
        missing = head.toString('utf8',0,23)==='error: cannot open file' ||
          (!!archive && head.toString('utf8',0,19)==='error: missing file')
        if (missing) continue
        const valid = kind === 'AUDIO' ? head.toString('ascii',0,4)==='RIFF' && head.toString('ascii',8,12)==='WAVE'
          : head.readUInt32LE(0)===0xa1b2c3d4 || head.toString('ascii',0,3)==='LZO'
        if (!valid) throw Error('Unexpected capture format')
        yield head
      }
      // A member absent from an existing archive yields EOF without a body.
      // Verify completion separately so a partial multipart PCAP is never served.
      if (archive && !missing) {
        const status = await archiveText(endpoint,'getfile_in_tar_check_complete '+member,signal)
        if (!size && status==='uncomplete') missing = true
        else if (status!=='OK') throw Error('Incomplete archive member')
      }
      if (!checked && !missing) throw Error('Short manager file')
    }
    const stream=createWriteStream(destination, { flags: 'wx', mode: 0o600 })
    // A fast rejection can beat an asynchronous open. Own the path before
    // starting the transfer and wait for the OS handle to close before unlink.
    await once(stream,'open')
    const closed = new Promise<void>(resolve => stream.once('close', resolve))
    try {
      await pipeline(validated(), stream, { signal })
    } catch (error) {
      stream.destroy()
      await closed
      await unlink(destination).catch(()=>{})
      throw error
    }
    await closed
    if (missing) await unlink(destination)
    return !missing
  }
  if (await download()) return true
  // Prepared WAV files are separate. The caller falls back to SIP + RTP.
  if (kind==='AUDIO') return false
  const archives=await minuteArchives(endpoint,date,kind,signal)
  // Rotated archives share one minute. SQL offsets alone don't identify
  // which archive owns a part. Never mix offsets from different files.
  if(positions && archives.length===1 && (kind==='SIP'||kind==='RTP')) {
    const offsets=archiveOffsets(await positions())
    if(offsets!=='x' && await download(archives[0],offsets)) return true
  }
  for (const archive of archives) {
    if (await download(archive)) return true
  }
  return false
}
