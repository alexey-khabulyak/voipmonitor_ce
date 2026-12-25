import { sql } from 'kysely'

// INFORMATION_SCHEMA can include other grantees. Match the authenticated
// MySQL account (including its host), not the client's connection address.
const mine=sql`privilege_type='DELETE' and grantee=concat(
  quote(left(current_user(),char_length(current_user())-char_length(substring_index(current_user(),'@',-1))-1)),
  '@',quote(substring_index(current_user(),'@',-1)))`

export function deletePrivilege(table?:string) {
  const target=table===undefined ? sql`c.table_name` : sql`${table}`
  return sql`exists(
    select 1 from information_schema.table_privileges where table_schema=database()
      and table_name=${target} and ${mine}
    union all select 1 from information_schema.schema_privileges where table_schema=database() and ${mine}
    union all select 1 from information_schema.user_privileges where ${mine}
  )`
}
