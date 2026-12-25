import { rtpColumn } from './native-rtp-side.ts'
import { sensorBoundary,sensorUtcColumn,sensorZone } from './sensor-clock.ts'
import { createError } from 'h3'
import { sql, type Kysely, type RawBuilder } from 'kysely'
import { isIPv4 } from 'node:net'
import { codecName } from '../../shared/cdr.ts'
import type { ReportTable } from '../../shared/nativeReportPreview.ts'
import { alertIds } from '../../shared/nativeReportParameters.ts'
import type { Schema } from './db.ts'
import type { ServerIdentity } from './unrestricted.ts'
import { headerMapping, nativeHeaderCatalog } from './native-header-rules.ts'
import { reportAccess } from './native-report-scope.ts'

export type DetailOptions={pmd_mos_border_1?:number|null,pmd_mos_border_2?:number|null,pmd_proxy_ip?:string|null,
  pmd_cdr_custom_headers_id?:number|null,report_type:number,alerts_include_ids?:string|null,alerts_exclude_ids?:string|null,ip?:string|null,number?:string|null,
  mos_side?:number|null,jitter_side?:number|null,packets_lost_side?:number|null,
  mos_lt?:number|null,jitter_gt?:number|null,packets_lost_perc_gt?:number|null,one_way?:number|null,without_stream?:number|null,duration_gt?:number|null,
  pdd_gt?:number|null,pdd_lt?:number|null,cc_interval_type?:number|null,cc_interval_count?:number|null}
type Db=Kysely<Schema>
function invalid():never {
  throw createError({statusCode:422,statusMessage:'Unsupported report parameters'})
}

export async function alertStats(db:Db,row:DetailOptions,actor:ServerIdentity,uid:number,start:string,end:string) {
  const filter=(ids:string|null|undefined,exclude:boolean)=>{
    if (!ids) return sql``
    if (!alertIds.safeParse(ids).success) invalid()
    return sql`and r.id ${exclude ? sql`not` : sql``} in (${sql.join(ids.split(',').map(Number))})`
  }
  const {rows}=await sql<{label:string|null,n:number}>`select r.descr label,count(*) n from alerts_sended s
    join alerts r on r.id=s.alerts_id join users u on u.id=${uid}
    where s.send_time>=${start} and s.send_time<${end} and ${reportAccess(false,actor,'alerts')}
    ${filter(row.alerts_include_ids,false)} ${filter(row.alerts_exclude_ids,true)}
    group by r.id,r.descr order by n desc,r.id limit 10001`.execute(db)
  if (rows.length>10000) invalid()
  const total=rows.reduce((n,r)=>n+Number(r.n),0)
  return [{headings:['Alert description','Occurrences','%'],lines:rows.map(r=>[r.label ?? '',String(r.n),(r.n*100/total).toFixed(1)])}]
}

type Call={
  id:string,start:string,seconds:number,caller:string,called:string,payload:number|null,
  src:string,dst:string,a:string|null,b:string|null,mos:number|null,loss:number|null,jitter:number|null,
  connected:number|null,rtcp:number|null
}
function duration(n:number) {
  return [Math.floor(n/60),Math.floor(n%60)].map(x=>String(x).padStart(2,'0')).join(':')
}

export function incidents(calls:Call[],row:DetailOptions,limit:number|null) {
  const parameters:ReportTable={headings:['Parameter','Condition','Worst','Count','%'],lines:[]}
  const bad:ReportTable={headings:['Flags','ID','Call start ('+sensorZone()+')','Duration','Codec','From','To','SIP IP A','SIP IP B',
    'RTP IP A','RTP IP B','MOS','PL','RTCP loss','Jitter','One-way audio','Missing RTP'],lines:[]}
  const links:string[]=[]
  const side=(value?:number|null)=>value===1?' A':value===2?' B':''
  const metrics=[
    {key:'mos',flag:'M',name:'MOS'+side(row.mos_side),threshold:row.mos_lt,digits:1,less:true},
    {key:'loss',flag:'P',name:'PL'+side(row.packets_lost_side),threshold:row.packets_lost_perc_gt,digits:3,less:false},
    {key:'jitter',flag:'J',name:'Jitter'+side(row.jitter_side),threshold:row.jitter_gt,digits:1,less:false},
  ] as const
  const flags=calls.map(()=>'')
  const share=(n:number)=>calls.length ? (n*100/calls.length).toFixed(1) : ''
  for(const {key,flag,name,threshold,digits,less} of metrics) {
    if (!threshold) continue
    let count=0,worst:number|null=null
    calls.forEach((c,i)=>{
      const v=c[key]
      if (v==null) return
      worst=worst===null ? v : (less ? Math.min : Math.max)(worst,v)
      if (less ? v<threshold : v>threshold) { flags[i]+=flag; count++ }
    })
    parameters.lines.push([name,(less ? '< ' : '> ')+threshold, worst==null ? '' : Number(worst).toFixed(digits),String(count),share(count)])
  }
  let missing=0,oneWay=0
  calls.forEach((c,i)=>{
    const absent=c.connected!=null && !c.a && !c.b
    const single=c.connected!=null && Boolean(c.a)!==Boolean(c.b)
    if (row.one_way && single) { flags[i]+='O'; oneWay++ }
    if (row.without_stream && absent) { flags[i]+='R'; missing++ }
    if (!flags[i] && (row.mos_lt || row.jitter_gt || row.packets_lost_perc_gt || row.one_way || row.without_stream)) return
    links.push(String(c.id))
    if (limit && bad.lines.length>=limit) return
    bad.lines.push([flags[i]!,String(c.id),c.start,duration(c.seconds),codecName(c.payload),c.caller ?? '',c.called ?? '',
      c.src ?? '',c.dst ?? '',c.a ?? '',c.b ?? '',c.mos?.toFixed(1) ?? '',c.loss==null ? '' : c.loss.toFixed(3)+'%',
      c.rtcp==null ? '' : String(c.rtcp),c.jitter?.toFixed(1) ?? '',single ? 'X' : '',absent ? 'X' : ''])
  })
  if (!links.length) return {tables:[],links}
  if (row.one_way) parameters.lines.push(['One-way audio','','',String(oneWay),share(oneWay)])
  if (row.without_stream) parameters.lines.push(['Missing RTP','','',String(missing),share(missing)])
  parameters.lines.push(['Incidents','','',String(links.length),share(links.length)])
  return {tables:[parameters,bad],links}
}

// Read stable keyset pages in the preview's repeatable-read transaction.
// Pairing can span pages. Bound retained data by size and reject a partial report.
export async function detailPages<T extends {id:string,start:string}>(db:Db,query:RawBuilder<T>) {
  const calls:T[]=[]
  let bytes=0
  for (;;) {
    const last=calls.at(-1)
    const cursor=last ? sql`and (c.calldate>${last.start} or (c.calldate=${last.start} and c.ID>${last.id}))` : sql``
    const {rows}=await sql<T>`${query} ${cursor} order by c.calldate,c.ID limit 1000`.execute(db)
    bytes+=Buffer.byteLength(JSON.stringify(rows))
    if (bytes>24*1024*1024) invalid()
    calls.push(...rows)
    if (rows.length<1000) return calls
  }
}

export async function rtpDetails(db:Db,row:DetailOptions,where:RawBuilder<unknown>,limit:number|null) {
  const rows=await detailPages(db,sql<Call>`select cast(c.ID as char) id,cast(c.calldate as char) start,c.duration seconds,
      c.connect_duration connected,c.caller,c.called,c.payload,inet_ntoa(c.sipcallerip) src,inet_ntoa(c.sipcalledip) dst,
      inet_ntoa(c.a_saddr) a,inet_ntoa(c.b_saddr) b,${sql.ref('c.'+rtpColumn('mos_min_mult10',row.mos_side))}/1e1 mos,
      ${sql.ref('c.'+rtpColumn('packet_loss_perc_mult1000',row.packets_lost_side))}/1e3 loss,
      ${sql.ref('c.'+rtpColumn('jitter_mult10',row.jitter_side))}/1e1 jitter,
      greatest(coalesce(c.a_rtcp_loss,c.b_rtcp_loss),coalesce(c.b_rtcp_loss,c.a_rtcp_loss)) rtcp
    from cdr c join cdr_next n on n.cdr_ID=c.ID and n.calldate=c.calldate where ${where}
    ${row.duration_gt ? sql`and c.duration>${row.duration_gt}` : sql``}
    ${row.pdd_gt ? sql`and c.progress_time>${row.pdd_gt}` : sql``}
    ${row.pdd_lt ? sql`and c.progress_time<${row.pdd_lt}` : sql``}`)
  return incidents(rows,row,limit)
}

type ProxyCall=Pick<Call,'id'|'start'|'seconds'|'caller'|'called'|'payload'|'src'|'dst'> & {
  name:string, parent:string|null, a:number|null, b:number|null
}

export async function proxyDetails(db:Db,row:DetailOptions,where:RawBuilder<unknown>,limit:number|null) {
  const ips=(row.pmd_proxy_ip ?? '').split(/[,\n]/).map(s=>s.trim())
  if (!ips.length || !ips.every(isIPv4)) invalid()
  const header=(await nativeHeaderCatalog(db)).cdr.find(h=>h.id===row.pmd_cdr_custom_headers_id)
  const ref=header && headerMapping('cdr',header.key)
  if (!ref) invalid()
  const fixed=ref.table==='cdr_next'
  const addresses=ips.map(ip=>sql`inet_aton(${ip})`)
  const rows=await detailPages(db,sql<ProxyCall>`select cast(c.ID as char) id,cast(c.calldate as char) start,c.duration seconds,
      c.caller,c.called,c.payload,inet_ntoa(c.sipcallerip) src,inet_ntoa(c.sipcalledip) dst,
      n.fbasename name,${sql.ref((fixed ? 'n.' : 'h.')+ref.column)} parent,
      c.a_mos_min_mult10 a,c.b_mos_min_mult10 b
    from cdr c join cdr_next n on n.cdr_ID=c.ID and n.calldate=c.calldate
    ${fixed ? sql`` : sql`left join ${sql.table(ref.table)} h on h.cdr_ID=c.ID and h.calldate=c.calldate`}
    where ${where} and (c.sipcallerip in (${sql.join(addresses)}) or c.sipcalledip in (${sql.join(addresses)}))`)
  return proxyPairs(rows,row,limit)
}

// A proxy header is a reference to the first leg's stored basename. Two
// identical header values alone do not form a pair.
export function proxyPairs(calls:ProxyCall[],row:DetailOptions,limit:number|null) {
  const lower=Number(row.pmd_mos_border_1),upper=Number(row.pmd_mos_border_2)
  const parents=new Map<string,ProxyCall>()
  for(const call of calls) {
    if (!call.name) continue
    if (parents.has(call.name)) invalid()
    parents.set(call.name,call)
  }
  const bad:ReportTable={headings:['ID','Call start ('+sensorZone()+')','Duration','Codec','From','To','MOS A','MOS B','SIP IP A','SIP IP B'],lines:[]}
  const links=new Set<string>()
  let all=0,errors=0
  function add(call:ProxyCall,index:number) {
    links.add(call.id)
    const mos=(value:number|null,side:string)=>value==null ? '' : (value/10).toFixed(1)+' ('+index+side+')'
    bad.lines.push([call.id,call.start,duration(call.seconds),codecName(call.payload),call.caller ?? '',call.called ?? '',
      mos(call.a,index===1?'I':'E'),mos(call.b,index===1?'E':'I'),call.src,call.dst])
  }
  for(const child of calls) {
    const parent=child.parent && parents.get(child.parent)
    if (!parent) continue
    all++
    if (child===parent) continue
    const degraded=(incoming:number|null,outgoing:number|null)=>
      incoming!=null && outgoing!=null && incoming>=upper*10 && outgoing<=lower*10
    if (!degraded(parent.a,child.a) && !degraded(child.b,parent.b)) continue
    errors++
    if (limit && bad.lines.length+2>limit) continue
    add(parent,1)
    add(child,2)
  }
  if (!errors) return {tables:[],links:[]}
  const summary={headings:['Total','Errors','Errors (%)'],lines:[[String(all),String(errors),(100*errors/all).toFixed(1)+'%']]}
  return {tables:[summary,bad],links:[...links]}
}
// Count simultaneous calls with a sweep over starts and ends, including calls
// spanning multiple intervals. Endpoints are exclusive, as in the CDR query.
export function trafficPeaks(calls:{at:number,seconds:number}[],width:number,count:number,cps:boolean) {
  const values=Array<number>(count).fill(0)
  const events=new Map<number,number>()
  for(const {at,seconds} of calls) {
    const t=cps ? Math.floor(at) : at
    events.set(t,(events.get(t) ?? 0)+1)
    if (!cps) {
      const end=at+Math.max(0.001,seconds)
      events.set(end,(events.get(end) ?? 0)-1)
    }
  }
  let active=0,previous=0
  for(const [t,n] of [...events].sort(([a],[b])=>a-b)) {
    const index=Math.floor(t/width)
    if (!cps) {
      for(let i=previous+1;i<Math.min(count,Math.ceil(t/width));i++) values[i]=active
      active+=n
      previous=index
    }
    if (index>=0 && index<count) values[index]=Math.max(values[index]!,cps ? n : active)
  }
  return values
}

export async function trafficReport(db:Db,row:DetailOptions,scope:RawBuilder<unknown>,end:string) {
  const width=[0,60,3600,86400][row.cc_interval_type ?? 0],count=row.cc_interval_count
  if (!width || !count || count<1 || count>10080) invalid()
  const finish=Date.parse(end.replace(' ','T')+'Z')
  const start=finish-count*width*1000
  const stamp=new Date(start).toISOString().slice(0,19).replace('T',' ')
  const cps=row.report_type===50
  const {rows}=await sql<{offset_ms:number,dur:number}>`select timestampdiff(microsecond,${stamp},${sensorUtcColumn(sql`c.calldate`,stamp,end)}) div 1000 offset_ms,
      c.duration dur from cdr c where c.calldate>=${sensorBoundary(stamp)} and c.calldate<${sensorBoundary(end)} and ${scope} limit 100001`.execute(db)
  if (rows.length>100000) invalid()
  if (!rows.length) return []
  const peaks=trafficPeaks(rows.map(r=>({at:Number(r.offset_ms)/1000,seconds:Number(r.dur)})),width,count,cps)
  return [{headings:['Day',...width<86400 ? ['Time'] : [],cps ? 'CPS' : 'Concurrent calls'],lines:peaks.map((v,i)=>{
    const date=new Date(start+i*width*1000).toISOString()
    return [date.slice(0,10),...width<86400 ? [date.slice(11,width===60 ? 16 : 13)] : [],String(v)]
  })}]
}
