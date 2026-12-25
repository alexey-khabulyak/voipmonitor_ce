type Note = { id: string, revision: number | string, body: string }

// Never adopt a revision that the author of the draft did not edit.
export function refreshedDraft(original: Note | 'new', text: string, rows: Note[], known: Set<string>) {
  if (original === 'new') {
    return rows.some(item => item.body === text && !known.has(item.id)) ? 'saved' : 'keep'
  }
  const current = rows.find(item => item.id === original.id)
  if (current?.body === text) return 'saved'
  return current?.revision === original.revision ? 'keep' : 'conflict'
}
