import { sql } from 'kysely'

// Recheck the effective role in the same statement as a protected read or
// write. Some callers only join users u. Missing primary groups deny access.
export const effectiveAdmin = sql`(case when coalesce(u.id_group,0)=0 then u.is_admin
  else (select ag.is_admin from ${sql.table('groups')} ag where ag.id=u.id_group) end)=1`

export function profileAllows(key:'can_reports_edit'|'can_reports_show_sent'|'can_alerts_edit'|'can_tracker'|'can_cdr') {
  return sql`(${effectiveAdmin} or (case when coalesce(u.id_group,0)=0 then ${sql.ref('u.'+key)} else ${sql.ref('g.'+key)} end)=1)`
}
