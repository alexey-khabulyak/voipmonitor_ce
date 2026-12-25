import { createError } from 'h3'
import { createHash } from 'node:crypto'
import { sql, type Kysely } from 'kysely'
import type { Identity } from '../../shared/access.ts'
import type { PreferenceKey, Preferences } from '../../shared/preferences.ts'
import type { Schema } from './db.ts'
import { configuredGuiTimeZone } from './native-cdr-period.ts'
import { preferenceColumns, preferenceScope } from './account-preferences.ts'
import { gridNames, nativeGrid, personalGridRow, type GridKey } from './native-columns.ts'

type Change = { key:PreferenceKey, revision:number, value:string }
type Field = { source:string, col:string, actions:string }
type Row = { id:number, config:string|null, personal:number|string|null }
const revision=(...parts:unknown[])=>createHash('sha256').update(JSON.stringify(parts)).digest().readUIntBE(0,6)
function refuse(statusCode:number):never { throw createError({statusCode}) }

export function nativePreferences(db:Kysely<Schema>,user:Identity,change?:Change) {
  const account=user.id, masked=!!user.numberMask
  if(user.provider!=='voipmonitor' || !/^gui:[1-9]\d*$/.test(account) || user.pending) refuse(403)
  const owner=Number(account.slice(4))
  const settings:Preferences['settings']={}
  return db.transaction().setIsolationLevel('repeatable read').execute(async trx=>{
    const meta=await sql<Field>`select table_name as source,column_name as col,privileges as actions
      from information_schema.columns where table_schema=database() and
      (table_name='custom_config' or (table_name='users' and column_name in ('default_lang','hide_user_configuration','uc_csv_field_separator','uc_disable_confirm_before_unload')))`.execute(trx)
    const allowed=(table:string,action:string,...names:string[])=>names.every(name=>meta.rows.some(row=>
      row.source===table && row.col===name && row.actions.split(',').includes(action)))
    const language=allowed('users','select','default_lang')
    const editable=allowed('users','update','default_lang')
    const hide=allowed('users','select','hide_user_configuration')
    const personal={csvSeparator:'uc_csv_field_separator',confirmClose:'uc_disable_confirm_before_unload'} as const
    const keys=['csvSeparator','confirmClose'] as const
    const editProfile=change && (change.key==='language' && editable ||
      keys.some(k=>k===change.key && allowed('users','update',personal[k])))
    const lock=!change ? sql`` : editProfile ? sql`for update` : sql`lock in share mode`
    const profile=(await sql<{lang:string|null,hidden:number|null}>`select
      ${language ? sql`default_lang` : sql`null`} as lang, ${hide ? sql`hide_user_configuration` : sql`1`} as hidden
      from users where id=${owner} and username=${user.name} ${lock}`.execute(trx)).rows[0]
    if(!profile) refuse(403)
    const writable=profile.hidden===0
    const zone=configuredGuiTimeZone()
    if(!change && zone) settings.timeZone={revision:0,readOnly:true,value:zone}
    if(language && (!change || change.key==='language')) {
      let lang=profile.lang
      const readOnly=!writable || !editable || !!lang && lang!=='ru' && lang!=='en'
      if(change) {
        if(readOnly || !['ru','en'].includes(change.value)) refuse(403)
        if(change.revision!==revision(owner,lang)) refuse(409)
        lang=change.value
        await sql`update users set default_lang=${lang} where id=${owner}`.execute(trx)
      }
      settings.language={revision:revision(owner,lang),value:lang==='ru'||lang==='en'?lang:null,readOnly}
    }

    for(const key of keys) {
      const field=personal[key]
      if ((change && change.key!==key) || !allowed('users','select',field)) continue
      const {rows}=await sql<{v:string|number|null}>`select ${sql.ref(field)} v from users where id=${owner}`.execute(trx)
      let raw=rows[0]?.v
      if (raw===undefined || (raw!==null && (key==='confirmClose' ? raw!==0 && raw!==1 : raw!=='comma' && raw!=='semicolon'))) continue
      const readOnly=!writable || !allowed('users','update',field)
      if(change) {
        if(readOnly) refuse(403)
        if(change.revision!==revision(owner,field,raw)) refuse(409)
        raw=key==='confirmClose' ? Number(change.value==='0') : change.value
        await sql`update users set ${sql.ref(field)}=${raw} where id=${owner}`.execute(trx)
      }
      settings[key]={revision:revision(owner,field,raw),readOnly,
        value:key==='confirmClose' ? (raw===1?'0':'1') : String(raw ?? 'comma')}
    }

    const readable=allowed('custom_config','select','id','user_id','subsystem','name','config','priv',
      'parameter','user_id_custom_login','user_ids','user_ids_edit','group_ids','group_ids_edit')
    const canUpdate=writable && allowed('custom_config','update','config')
    const canInsert=writable && allowed('custom_config','insert','subsystem','user_id','priv','name','config')
    if(readable) for(const key of Object.keys(gridNames) as GridKey[]) {
      if((change && change.key!==key) || !preferenceScope(user,key)) continue
      const name=gridNames[key]
      const rows=(await sql<Row>`select id,if(char_length(config)<=65536,config,null) as config,
        (priv=1 and parameter is null and user_id_custom_login is null and user_ids is null and
         user_ids_edit is null and group_ids is null and group_ids_edit is null and
         binary name=${name} and binary subsystem='parameters') as personal
        from custom_config where user_id=${owner} and subsystem='parameters' and name=${name}
        limit 2 ${change && (canUpdate || canInsert) ? sql`for update` : sql``}`.execute(trx)).rows
      const row=rows[0]
      // No unique key on (user_id,subsystem,name). Never guess between duplicates or edit a shared template.
      if(!personalGridRow(rows)) continue
      const defaults=preferenceColumns(user,key)
      const raw=row?.config ?? '{}'
      const layout=nativeGrid(key,raw,defaults)
      if(!layout) continue
      const readOnly=row ? !canUpdate : !canInsert
      const version=revision(owner,name,row?.id,raw)
      if(!change) {
        settings[key]={revision:version,value:layout.value,readOnly}
        continue
      }
      if(readOnly) refuse(403)
      if(version!==change.revision) refuse(409)
      const config=layout.merge(change.value)
      const saved=nativeGrid(key,config,defaults)
      if(!saved) refuse(409)
      let id=row?.id
      if(row) {
        if(saved.value!==layout.value) await sql`update custom_config set config=${config}
          where id=${id} and user_id=${owner}`.execute(trx)
      } else if(saved.value!==layout.value) {
        const insert=await sql`insert into custom_config (subsystem,user_id,priv,name,config)
          values ('parameters',${owner},1,${name},${config})`.execute(trx)
        id=Number(insert.insertId)
      }
      settings[key]={revision:saved.value===layout.value ? version : revision(owner,name,id,config),
        value:saved.value,readOnly:id ? !canUpdate : !canInsert}
    }
    if(change && !settings[change.key]) refuse(403)
    return {account,masked,settings}
  })
}
