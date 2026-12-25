import { z } from 'zod'
import { createHash } from 'node:crypto'
import { sql, type QueryExecutorProvider } from 'kysely'
import type { JournalAccess } from '../../shared/access.ts'
import { messageMethods, messageTypes, type MessageRow } from '../../shared/messages.ts'
import { messageHeaderRule } from '../../shared/messageHeaders.ts'
import { applyRules, matches } from './rule-sql.ts'
import { validCallDate } from '../../shared/callDate.ts'
import { instant, periodHours, validPeriod } from '../../shared/cdrTemplates.ts'
import { sqlDate } from './filters.ts'
import { spoolStem } from './manager.ts'
import type { NumberMask, Visibility } from '../../shared/visibility.ts'
import { maskedNumber } from './number-mask.ts'
import { visibilityCondition } from './visibility.ts'

export const messageFilters = z.strictObject({
  method:z.enum(messageMethods).optional(),
  hours:z.coerce.number().pipe(periodHours).optional(),
  from:instant.optional(), to:instant.optional(),
  page:z.coerce.number().int().min(1).max(10000).default(1),
  sensorId:z.string().regex(/^\d{1,5}$/).transform(Number).pipe(z.int().max(65535)).optional(),
  number:z.string().trim().min(1).max(100).regex(/^[^\p{Cc}]+$/u).optional(),
  ip:z.ipv4().optional(),
  headerRule:z.string().transform((value,ctx)=>{
    const rule=messageHeaderRule(value)
    if (rule) return rule
    ctx.addIssue({code:'custom',message:'Invalid message header rule'})
    return z.NEVER
  }).optional(),
  code:z.string().regex(/^(?:[1-6]\d{2}|none)$/).optional(),
}).refine(validPeriod)
export const messageKey = z.strictObject({
  method:z.enum(messageMethods),
  time:z.string().refine(validCallDate),
  id:z.string().regex(/^[1-9]\d{0,19}$/).refine(id=>id.length<20||id<='18446744073709551615')
})
export type StoredMessage = Omit<MessageRow,'capture'> & { referenceBytes:Buffer|null, spool:number|null, pcapStored:number|string|null, micros:string|null }
type Filters=z.output<typeof messageFilters> & { transactionsOnly?:true }

// Only server code can set transactionsOnly. It participates in the cache
// key and applies to full counts, incremental counts and page queries.
export function allowedMessageFilters(q:z.output<typeof messageFilters>, access:JournalAccess):Filters|null {
  if(access==='all') return q
  if(access==='messages' && (!q.method || q.method==='MESSAGE')) return {...q,method:'MESSAGE'}
  if(access==='transactions' && q.method!=='MESSAGE') return {...q,transactionsOnly:true}
  return null
}
function messageBranches(q:Filters) {
  return q.transactionsOnly ? [false] : q.method ? [q.method==='MESSAGE'] : [true,false]
}
type Key=z.output<typeof messageKey>
export const messageSize=25

// MESSAGE is stored like a call. The other three methods share the sip_msg transaction journal.
function branch(isText:boolean,q:Filters,now:number,scopes?:Visibility[],key?:Key) {
  const table=isText ? sql`message` : sql`sip_msg`
  const time=isText ? sql`calldate` : sql`time`
  const source=isText ? sql`sipcallerip` : sql`ip_src`
  const destination=isText ? sql`sipcalledip` : sql`ip_dst`
  const caller=isText ? sql`caller` : sql`number_src`
  const called=isText ? sql`called` : sql`number_dst`
  const code=isText ? sql`lastSIPresponseNum` : sql`response_number`
  const where=[]
  if (scopes?.length) where.push(visibilityCondition(scopes,isText ? 'message' : 'sip_msg'))
  if (key) where.push(sql`ID=cast(${key.id} as unsigned)`,sql`${time}=${key.time}`)
  else {
    const start=q.from?new Date(q.from):new Date(now-(q.hours??24)*3600000)
    const end=q.to?new Date(q.to):new Date(now+1000)
    where.push(sql`${time}>=${sqlDate(start)}`,sql`${time}<${sqlDate(end)}`)
  }
  if (!isText) where.push(q.method && q.method!=='MESSAGE' ? sql`type=${messageTypes[q.method]}` : sql`type in (7,8,9)`)
  if (q.sensorId!=null) where.push(sql`id_sensor=${q.sensorId}`)
  if (q.ip) where.push(sql`(${source}=inet_aton(${q.ip}) or ${destination}=inet_aton(${q.ip}))`)
  // The sensor stores numbers in latin1, the connection uses UTF-8. Same literal search as in registrations.
  const contains=(field:ReturnType<typeof sql>,term:string)=>
    sql`locate(convert(${term} using utf8mb4), convert(${field} using utf8mb4) collate utf8mb4_unicode_ci)>0`
  if (q.number) where.push(sql`(${contains(caller,q.number)} or ${contains(called,q.number)})`)
  if (q.code) where.push(q.code==='none' ? sql`(${code} is null or ${code}=0)` : sql`${code}=${Number(q.code)}`)
  if (q.headerRule) {
    // Only sip_msg has a Call-ID and numeric CSeq. MESSAGE.fbasename is a storage key.
    const fields = {
      'Call-ID':isText ? null : sql`callid`,
      CSeq:isText ? null : sql`cseq`,
      'From.user':caller, 'To.user':called,
      'From.domain':isText ? sql`caller_domain` : sql`domain_src`,
      'To.domain':isText ? sql`called_domain` : sql`domain_dst`,
    }
    const {name,pattern} = q.headerRule
    const field = fields[name]
    if (!field) where.push(sql`0=1`)
    else {
      where.push(name==='CSeq' ? sql`${field} is not null` : sql`nullif(trim(${field}), '') is not null`)
      where.push(applyRules(pattern,rule=>matches(field,rule,name==='Call-ID')))
    }
  }
  const base=sql`from ${table} where ${sql.join(where,sql` and `)}`
  const fields=isText ? sql`'MESSAGE' as method, null as sport, null as dport,
    caller_domain as callerDomain, called_domain as calledDomain, fbasename as reference, cast(fbasename as binary) as referenceBytes,
    null as cseq, response_time as latency, null as repeats, content_length as bytes,
    null as micros, (length(fbasename)>0) as pcapStored`
    : sql`case type when 7 then 'SUBSCRIBE' when 8 then 'OPTIONS' when 9 then 'NOTIFY' end as method,
      port_src as sport, port_dst as dport, domain_src as callerDomain, domain_dst as calledDomain,
      callid as reference, cast(callid as binary) as referenceBytes, cseq, response_duration_ms as latency, request_repetition as repeats,
      request_content_length as bytes, time_us as micros, (flags & 1) as pcapStored`
  return {
    table, time, base,
    count:sql`select count(*) as n ${base}`,
    rows:sql<StoredMessage>`select ID as id, ${time} as time, id_sensor as sensorId, spool_index as spool,
      inet_ntoa(${source}) as source, inet_ntoa(${destination}) as destination, ${caller} as caller,
      ${called} as called, nullif(${code},0) as code, ${fields} ${base}`
  }
}

export function messageSql(q:Filters,now:number,scopes?:Visibility[]) {
  const branches=messageBranches(q).map(v=>branch(v,q,now,scopes))
  const offset=(q.page-1)*messageSize
  const order=sql`order by time desc, id desc, method asc`
  // Limit each branch before combining the two indexed time ranges.
  const parts=branches.map(b=>sql`(\n${b.rows} ${order} limit ${offset+messageSize})`)
  return {
    count:sql<{total:string}>`select sum(n) as total from (${sql.join(branches.map(b=>b.count),sql` union all `)}) counts`,
    rows:sql<StoredMessage>`select * from (${sql.join(parts,sql` union all `)}) history ${order} limit ${messageSize} offset ${offset}`
  }
}

type MessageBaseline = { n:string, lastId:string, kind:string|number }
type MessageCount = { at:number, baseline:Promise<MessageBaseline[]> }

// Each baseline is one consistent SQL statement. Only counts and watermarks
// survive a request, never addresses, message bodies or unmasked rows.
export function createMessageCounter() {
  const cache = new Map<string,MessageCount>()
  const pending = new Map<string,Promise<number>>()
  return async (db:QueryExecutorProvider, q:Filters, now:number, scopes:Visibility[] = [], refresh=false) => {
    const key = createHash('sha256').update(JSON.stringify([q,scopes])).digest('hex')
    if (!refresh || q.page !== 1) {
      cache.delete(key)
      return Number((await messageSql(q,now,scopes).count.execute(db)).rows[0]!.total)
    }
    const tick = key + ':' + Math.floor(now/1000)
    const running = pending.get(tick)
    if (running) return running
    const result = update(key,db,q,now,scopes)
    pending.set(tick,result)
    try { return await result } finally { pending.delete(tick) }
  }
  async function update(key:string,db:QueryExecutorProvider,q:Filters,now:number,scopes:Visibility[]) {
    const entry = cache.get(key)
    const kinds = messageBranches(q)
    if (!entry || now < entry.at || now-entry.at >= 30000) {
      const parts = kinds.map(text => {
        const {table,base} = branch(text,q,now,scopes)
        return sql`select count(*) as n, ${Number(text)} as kind,
          (select coalesce(max(ID),0) from ${table}) as lastId ${base}`
      })
      const baseline = sql<MessageBaseline>`${sql.join(parts,sql` union all `)}`.execute(db).then(r=>r.rows)
      if (cache.size >= 128) cache.delete(cache.keys().next().value!)
      cache.set(key,{at:now,baseline})
      try { return (await baseline).reduce((sum,r)=>sum+Number(r.n),0) }
      catch (e) {
        if (cache.get(key)?.baseline === baseline) cache.delete(key)
        throw e
      }
    }
    const previous = await entry.baseline
    // New IDs include delayed writes with timestamps anywhere in the window.
    // For older IDs only the two moving time edges can change membership.
    const delta = previous.flatMap(row => {
      const text = !!Number(row.kind)
      const current = branch(text,q,now,scopes)
      const last = sql`cast(${row.lastId} as unsigned)`
      const parts = [sql`select count(*) as n, 1 as signum ${current.base} and ID > ${last}`]
      if (!q.from && Math.floor(now/1000) > Math.floor(entry.at/1000)) {
        const old = branch(text,q,entry.at,scopes)
        const start = sqlDate(new Date(now-(q.hours??24)*3600000))
        const end = sqlDate(new Date(entry.at+1000))
        parts.push(sql`select count(*) as n, -1 as signum ${old.base} and ${old.time}<${start} and ID<=${last}`,
          sql`select count(*) as n, 1 as signum ${current.base} and ${current.time}>=${end} and ID<=${last}`)
      }
      return parts
    })
    const {rows} = await sql<{n:string,signum:string|number}>`${sql.join(delta,sql` union all `)}`.execute(db)
    return rows.reduce((sum,r)=>sum+Number(r.n)*Number(r.signum),previous.reduce((sum,r)=>sum+Number(r.n),0))
  }
}

export function storedMessage(key:Key,scopes?:Visibility[]) {
  return branch(key.method==='MESSAGE',{page:1,method:key.method},0,scopes,key).rows
}

export function messageStem(row:StoredMessage) {
  if (Number(row.pcapStored)!==1 || (row.spool??0)!==0 || !row.reference || !row.sensorId) return
  const name=spoolStem(row.referenceBytes ?? row.reference)
  if (row.method==='MESSAGE') return name.length<=255 && !['.','..'].includes(name) ? name : undefined
  if (row.cseq==null || !row.micros || !/^[1-9]\d{15}$/.test(row.micros)) return
  const prefix={OPTIONS:'OPT',SUBSCRIBE:'SUB',NOTIFY:'NTF'}[row.method]
  const stem=prefix+'_'+name+'_'+row.cseq+'_'+row.micros
  return stem.length<=255 ? stem : undefined
}

export function publicMessage(record:StoredMessage,mask?:NumberMask):MessageRow {
  if (mask) {
    // Both branches use reference for a potentially identifying Call-ID or file name.
    const {id,time,method,sensorId,source,destination,sport,dport,caller,called,cseq,code,latency,repeats,bytes}=record
    return {id,time,method,sensorId,source,destination,sport,dport,cseq,code,latency,repeats,bytes,
      caller:caller ? maskedNumber(caller,mask) : null, called:called ? maskedNumber(called,mask) : null,
      callerDomain:null,calledDomain:null,reference:null,capture:false}
  }
  const {spool,pcapStored,micros,referenceBytes,...row}=record
  return {...row,capture:!!messageStem(record)}
}
