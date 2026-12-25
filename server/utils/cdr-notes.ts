import { z } from 'zod'
import { type CallKey } from '../../shared/cdrLinks.ts'
import { nativeLegNotes, nativeNoteAccess, nativeNoteMarkers, readOnlyNotes } from './native-notes.ts'
import type { H3Event } from 'h3'
import { recordKey } from './call-key.ts'
import { attachmentInput } from '../../shared/nativeAttachment.ts'
const body = z.string().trim().min(1).max(2000).refine(value => !/\p{Surrogate}/u.test(value))
const target = { id: recordKey.shape.ID, revision: z.union([z.number().int().positive().max(4294967295), z.string().regex(/^[0-9a-f]{64}$/)]) }
export const noteChange = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), body, file:attachmentInput.optional() }),
  z.strictObject({ action: z.literal('edit'), ...target, body }),
  z.strictObject({ action: z.literal('delete'), ...target }),
])

export type NoteChange = z.infer<typeof noteChange>

// List queries never retrieve the text of notes. A storage outage must not block CDR.
export async function notedCallKeys(rows: CallKey[]) {
  if (!rows.length) return []
  try {
    const db = database()
    if (await nativeNoteAccess(db)) return await nativeNoteMarkers(db,rows)
    return []
  } catch (error) {
    console.error('CDR note indicators unavailable', (error as { code?: string }).code)
    return []
  }
}

export async function legNotes(event:H3Event, change?:NoteChange) {
  const { id, date } = readCallKey(event)
  const identity = event.context.identity
  await readLeg(id, date, identity.scopes)
  const source = database()
  const native = await nativeNoteAccess(source)
  if (!native) throw createError({statusCode:503,statusMessage:'CDR notes unavailable'})
  const rights = identity.grants.includes('writeNotes')
    ? native : readOnlyNotes
  if (change && !rights[change.action==='delete' ? 'remove' : change.action]) throw createError({statusCode:403})
  const attach=rights.create && native.attach
  if(change?.action==='create' && change.file && !attach) throw createError({statusCode:403})
  const actions=[rights.create && 'create',rights.edit && 'edit',rights.remove && 'remove',attach && 'attach']
  setResponseHeader(event,'x-note-actions',actions.filter(Boolean).join(','))
  const uid= (change?.action!=='create' || native.author) ? Number(identity.id.slice(4)) : undefined
  return nativeLegNotes(source,{ID:id,calldate:date},identity.name,change,uid)
}
