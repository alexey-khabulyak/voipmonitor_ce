import { mysqlTransport } from './mysql-tls.ts'
import { Kysely, MysqlDialect } from 'kysely'
import { createConnection, createPool } from 'mysql2'
import type { CompiledQuery } from 'kysely'
import { readSnapshot, streamExport, type Snapshot } from './export-stream.ts'
import { boundedReadPool, exportSeconds, limitStatements, readSeconds, withRead, type ReadResponse } from './read-queries.ts'

export interface Schema {
  cdr: {
    id_sensor: number | null
    ID: string
    calldate: string
    callend: string | null
    progress_time: number | null
    response_time_100: number | null
    response_time_xxx: number | null
    first_rtp_time: number | null
    post_bye_delay: number | null
    bye: number | null
    reason_sip_cause: number | null
    reason_sip_text_id: number | null
    reason_q850_cause: number | null
    reason_q850_text_id: number | null
    a_rtcp_loss: number | null, b_rtcp_loss: number | null
    a_rtcp_avgfr_mult10: number | null, b_rtcp_avgfr_mult10: number | null
    a_rtcp_maxfr: number | null, b_rtcp_maxfr: number | null
    a_rtcp_avgjitter_mult10: number | null, b_rtcp_avgjitter_mult10: number | null
    a_rtcp_maxjitter: number | null, b_rtcp_maxjitter: number | null
    a_rtcp_avgrtd_mult10: number | null, b_rtcp_avgrtd_mult10: number | null
    a_rtcp_maxrtd_mult10: number | null, b_rtcp_maxrtd_mult10: number | null
    a_rtp_ptime: number | null
    b_rtp_ptime: number | null
    a_received: number | null, b_received: number | null
    payload: number | null
    max_retransmission_invite: number | null
    vlan: number | null
    sighup: number | null
    ttl_min: number | null, ttl_max: number | null, ttl_avg_mult10: number | null
    a_ttl_min: number | null, a_ttl_max: number | null, a_ttl_avg_mult10: number | null
    b_ttl_min: number | null, b_ttl_max: number | null, b_ttl_avg_mult10: number | null
    a_reordered: number | null, b_reordered: number | null
    whohanged: 'caller' | 'callee' | null
    a_ua_id: number | null
    b_ua_id: number | null
    lastSIPresponse_id: number | null
    caller: string | null
    called: string | null
    callername: string | null
    caller_domain: string | null
    called_domain: string | null
    sipcallerport: number | null
    sipcalledport: number | null
    duration: number | null
    connect_duration: number | null
    lastSIPresponseNum: number | null
    a_mos_min_mult10: number | null
    b_mos_min_mult10: number | null
    sipcallerip: number | null
    sipcalledip: number | null
  }
  cdr_rtp: {
    cdr_ID: string, calldate: string, flags: string | null, ssrc: number | null
    saddr: number | null, daddr: number | null, sport: number | null, dport: number | null
    received: number | null, loss: number | null, payload: number | null
    avgjitter_mult10: number | null, maxjitter_mult10: number | null, packet_loss_perc_mult1000: number | null
    mos_f1_mult10: number | null, mos_f2_mult10: number | null, mos_adapt_mult10: number | null
  }
  cdr_ua: { id: number, ua: string }
  cdr_sip_response: { id: number, lastSIPresponse: string }
  cdr_sip_request: { id: number, request: string }
  cdr_reason: { id: number, reason: string | null }
  cdr_siphistory: { cdr_ID: string, calldate: string, time: string | null, SIPrequest_id: number | null,
    SIPresponse_id: number | null, SIPresponseNum: number | null }
  cdr_dtmf: { cdr_ID: string, calldate: string, firsttime: number | null, dtmf: string | null }
  cdr_next: { match_header: string | null, custom_header1: string | null, cdr_ID: string, calldate: string, fbasename: string, 'custom_header__Call-ID': string | null }
  cdr_proxy: { cdr_ID: string, calldate: string, dst: number }
}

// A slow journal or an export can occupy the entire analytics pool.
// Keep login and session checks bounded and independent of that queue.
let authDb: Kysely<Schema> | undefined
export function sessionDatabase() {
  if (!authDb) {
    const options=mysqlOptions()
    const pool=boundedReadPool(createPool({...options,connectionLimit:2,queueLimit:12}))
    authDb=new Kysely<Schema>({dialect:new MysqlDialect({pool})})
  }
  return authDb
}

// A stock sensor stores second offsets as DECIMAL(9,3). mysql2 returns
// DECIMAL as a string by default, even for these small durations. Leave
// wide decimals (including aggregates), BIGINT IDs and date strings intact.
export function sensorValue(field: { type:string, length:number, string:()=>string|null }, next:()=>unknown) {
  if ((field.type!=='NEWDECIMAL' && field.type!=='DECIMAL') || field.length>15) return next()
  const value=field.string()
  return value===null ? null : Number(value)
}

export function mysqlOptions() {
  const config = useRuntimeConfig()
  const {dbName:database,dbUser:user,dbPassword:password}=config
  if (typeof database !== 'string' || !database.trim() || database.trim()!==database)
    throw new Error('Invalid VoIPmonitor database name')
  return {
    host: config.dbHost, port: Number(config.dbPort), database, user, password,
    ...mysqlTransport(config.dbHost, config.dbCa, config.dbTls, config.dbAllowPublicKeyRetrieval),
    charset: 'UTF8MB4_UNICODE_CI', dateStrings: true, supportBigNumbers: true, bigNumberStrings: true,
    typeCast:sensorValue,
    connectTimeout: 5000,
  }
}

export function mysqlPool() {
  return createPool({ ...mysqlOptions(), connectionLimit: 4, queueLimit: 12 })
}

let db: Kysely<Schema> | undefined
let readers: ReturnType<typeof boundedReadPool> | undefined
export function database() {
  if (!db) {
    const options = mysqlOptions()
    const pool = readers = boundedReadPool(createPool({ ...options, connectionLimit: 4, queueLimit: 12 }))
    // Cancellation must still work when all four read connections are busy.
    db = new Kysely<Schema>({ dialect: new MysqlDialect({ pool, controlConnection: () => createConnection(options) }) })
  }
  return db
}

async function stopRead(threadId: number) {
  const control = createConnection(mysqlOptions())
  try {
    await control.promise().query({ sql: 'KILL QUERY ?', timeout: 5000 }, [threadId])
  } finally { control.destroy() }
}

export function analyticsSnapshot<T>(res: ReadResponse | undefined, run: (snapshot: Snapshot) => Promise<T>) {
  database()
  return withRead(res, ({ signal }) => readSnapshot(readers!, stopRead, signal, run))
}

export function exportRows<T>(query: CompiledQuery<T>, signal: AbortSignal) {
  database()
  return streamExport(readers!, query, signal, stopRead, (connection, exporting) => new Promise<void>((resolve, reject) =>
    limitStatements(connection, exporting ? exportSeconds : readSeconds, error => error ? reject(error) : resolve())))
}
