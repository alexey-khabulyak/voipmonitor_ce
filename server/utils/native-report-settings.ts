import { profileAllows, effectiveAdmin } from './native-admin.ts'
import { createHash } from 'node:crypto'
import { createError, isError } from 'h3'
import { sql, type Kysely } from 'kysely'
import type { Identity } from '../../shared/access.ts'
import type { ReportSettings, ReportSettingsChange } from '../../shared/nativeReports.ts'
import type { Schema } from './db.ts'

function fail(statusCode:403|409|503):never {
  throw createError({statusCode,statusMessage:'Report settings unavailable'})
}

export function reportSettingsPatch(before:ReportSettings, change:ReportSettingsChange) {
  if (change.revision!==before.revision) fail(409)
  const owner=change.owner===undefined ? undefined : before.users?.find(u=>u.id===change.owner)
  if (change.owner!==undefined && !owner) fail(403)
  if (change.private!==undefined && (!before.canSetPrivate || !(owner || before.owner))) fail(403)
  return {
    owner:owner?.id===before.owner ? undefined : owner,
    privacy:change.private===before.private ? undefined : change.private,
  }
}

type SettingsRow = {owner_uid:number|null,private:number|null,disable:number|null,use_user_restriction:number|null}

export async function nativeReportSettings(db:Kysely<Schema>, actor:Identity, id:number, change?:ReportSettingsChange) {
  const uid=Number(actor.id.match(/^gui:([1-9]\d{0,9})$/)?.[1])
  const policy=actor.nativeActions?.reportSettings
  if (!uid || actor.provider!=='voipmonitor' || actor.pending || actor.numberMask ||
      !actor.nativeActions?.reportDefinitions || !policy || (!policy.transfer && !policy.privacy)) fail(403)
  if (policy.admin && (actor.restricted || !actor.grants.includes('users') || !actor.grants.includes('groups'))) fail(403)
  if (policy.transfer && !policy.admin) fail(403)
  try {
    return await db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
      const lock=change ? sql`lock in share mode` : sql``
      const profile=(await sql<{privateOnly:number|null}>`
        select case when coalesce(u.id_group,0)=0 then u.create_only_private_reports
          else g.create_only_private_reports end as privateOnly
        from users u left join ${sql.table('groups')} g on g.id=u.id_group
        where u.id=${uid} and coalesce(u.blocked,0)=0
          and ${profileAllows('can_reports_edit')}
          ${policy.admin ? sql`and ${effectiveAdmin}` : sql``}
        ${lock}`.execute(trx)).rows[0]
      if (!profile || (policy.privacy && profile.privateOnly!==0)) fail(403)
      const report=(await sql<SettingsRow>`
        select owner_uid,private,disable,use_user_restriction from daily_reports
        where id=${id} and coalesce(owner_uid_custom_login,0)=0 and coalesce(private,0) in (0,1)
          ${policy.admin ? sql`` : sql`and owner_uid=${uid}`}
          ${change ? sql`for update` : sql``}`.execute(trx)).rows[0]
      if (!report || (!policy.transfer && !report.owner_uid) || (report.owner_uid ?? 0)<0) fail(403)
      const directory=policy.transfer ? (await sql<{id:number,name:string|null,label:string}>`
        select id,name,coalesce(nullif(name,''),username,'') as label from users
        where id>0 and coalesce(char_length(name),0)<=128 order by label,id limit 2001 ${lock}`.execute(trx)).rows : undefined
      if (directory && directory.length>2000) fail(409)
      const users=directory?.map(u=>({id:u.id,name:u.label}))
      const revision=createHash('sha256').update(JSON.stringify([uid,id,policy,report,directory])).digest('hex')
      const data:ReportSettings={revision,owner:report.owner_uid || null,private:report.private===1,canSetPrivate:policy.privacy,users}
      if (!change) return data
      const {owner,privacy}=reportSettingsPatch(data,change)
      const fields=[]
      if (owner) {
        // The stock UPDATE copies users.name, including its distinct empty
        // and NULL representations. The login is only a dropdown fallback.
        const name=directory!.find(u=>u.id===owner.id)!.name
        fields.push(sql`owner_uid=${owner.id},owner_name=${name==='' ? null : name ?? ''}`)
      }
      if (privacy!==undefined) fields.push(sql`private=${Number(privacy)}`)
      if (fields.length) {
        const result=await sql`update daily_reports set ${sql.join(fields)} where id=${id}`.execute(trx)
        if (result.numAffectedRows!==BigInt(1)) fail(409)
      }
      return {ok:true}
    })
  } catch (error) {
    if (isError(error)) throw error
    fail(503)
  }
}
