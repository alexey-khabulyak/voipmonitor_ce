import { z } from 'zod'
import { directoryName } from './directories.ts'
import { mailRecipients } from './mail.ts'
import type { Permission } from './access.ts'

export const mailGroupData = z.strictObject({
  name:directoryName, note:z.string().trim().max(255).regex(/^[^\p{Cc}]*$/u),
  recipients:mailRecipients.min(1),
})
const id = z.uuid()
const revision = z.int().positive()
export const mailGroupChange = z.strictObject({ revision,id:id.optional(),data:mailGroupData.nullable() })
  .refine(value => !!value.id || !!value.data)
export const mailGroupList = z.strictObject({
  revision, rows:z.array(mailGroupData.extend({id})).max(200),
}).refine(list => new Set(list.rows.map(row=>row.id)).size===list.rows.length &&
  new Set(list.rows.map(row=>row.name.toLowerCase())).size===list.rows.length)
export type MailGroup = z.infer<typeof mailGroupList>['rows'][number]
export type MailGroupDirectory = z.infer<typeof mailGroupList> & { allowed:string[] }

// The same users can already see the SMTP list in either delivery form.
export function canReadMailGroups(grants:Permission[],restricted:boolean) {
  return !restricted && grants.includes('directories') && (grants.includes('reports') || grants.includes('alerts'))
}

export function addMailGroup(selected:string[],group:MailGroup,allowed:string[]) {
  if (!group.recipients.every(address=>allowed.includes(address))) return
  return [...new Set([...selected,...group.recipients])]
}
