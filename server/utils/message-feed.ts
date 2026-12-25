import type { JournalAccess } from '../../shared/access.ts'
import { createRevisionFeed, revisionStart } from './journal-feed.ts'
import { sql } from 'kysely'
import type { Visibility } from '../../shared/visibility.ts'
import { visibilityCondition } from './visibility.ts'

export function createMessageFeed(read:(scopes:Visibility[])=>Promise<string>,period=3000) {
  return createRevisionFeed('messages.history',read,period)
}

export function messageRevisionSql(scopes:Visibility[] = [], now = Date.now(), access:JournalAccess='all') {
  if(access==='none') throw new Error('No message history access')
  const start = revisionStart(now)
  const text=scopes.length ? sql`where calldate >= ${start} and ${visibilityCondition(scopes,'message')}` : sql``
  const transactions=scopes.length ? sql`where time >= ${start} and type in (7,8,9) and ${visibilityCondition(scopes,'sip_msg')}` : sql``
  if(access==='messages') return sql<{revision:string}>`select cast(coalesce(max(ID),0) as char) as revision from message ${text}`
  if(access==='transactions') return sql<{revision:string}>`select cast(coalesce(max(ID),0) as char) as revision from sip_msg ${scopes.length ? transactions : sql`where type in (7,8,9)`}`
  return sql<{revision:string}>`select concat_ws('/',
    coalesce((select max(ID) from message ${text}),0),
    coalesce((select max(ID) from sip_msg ${transactions}),0)) as revision`
}

export async function messageRevision(scopes?:Visibility[],access:JournalAccess='all') {
  const result=await messageRevisionSql(scopes,Date.now(),access).execute(database())
  return result.rows[0]!.revision
}

const feeds={
  all:createMessageFeed(messageRevision),
  messages:createMessageFeed(scopes=>messageRevision(scopes,'messages')),
  transactions:createMessageFeed(scopes=>messageRevision(scopes,'transactions')),
}
export function subscribeHistory(send:(payload:string)=>void,scopes:Visibility[]|undefined,access:JournalAccess) {
  if(access==='none') throw new Error('No message history access')
  return feeds[access](send,scopes)
}
