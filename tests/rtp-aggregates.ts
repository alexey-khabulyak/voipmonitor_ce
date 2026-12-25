import { DatabaseSync } from 'node:sqlite'
import { Kysely, SqliteDialect } from 'kysely'
import type { Schema } from '../server/utils/db.ts'
import { callSource } from '../server/utils/cdr-query.ts'
import { chartStreams } from '../server/utils/cdr-charts.ts'

type Stream = { calldate:string, ID:string, slot:number, direction:number,
  saddr:number, daddr:number, Mos:number|null, Loss:number|null, Jitter:number|null }

export async function aggregates(view:'dashboard'|'report', streams:Stream[]) {
  const sqlite = new DatabaseSync(':memory:')
  const db = new Kysely<Schema>({ dialect:new SqliteDialect({database:sqlite}) })
  sqlite.function('timestampdiff', (_unit,_start,stamp) => Number(stamp) * 60)
  try {
    sqlite.exec(`create table cdr(ID,calldate,a_mos_min_mult10,b_mos_min_mult10,primary key(ID,calldate));
      create table cdr_rtp(cdr_ID,calldate,flags,received,saddr,daddr,mos_f2_mult10,mos_f1_mult10,
        mos_adapt_mult10,packet_loss_perc_mult1000,avgjitter_mult10)`)
    const call = sqlite.prepare('insert or ignore into cdr values(?,?,null,null)')
    const rtp = sqlite.prepare('insert into cdr_rtp values(?,?,?,1,?,?,?,null,null,?,?)')
    for (const r of streams) {
      call.run(r.ID, r.slot)
      rtp.run(r.ID,r.slot,r.direction,r.saddr,r.daddr,r.Mos,r.Loss,r.Jitter)
    }
    const query = chartStreams(callSource(db,[],[]),0,60,view)
    const {sql,parameters} = query.compile()
    return sqlite.prepare(sql.replace('timestampdiff(second,', "timestampdiff('second',"))
      .all(...parameters as (string|number)[]) as unknown as Awaited<ReturnType<typeof query.execute>>
  } finally { await db.destroy() }
}
