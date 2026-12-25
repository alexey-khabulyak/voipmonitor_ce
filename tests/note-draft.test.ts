import test from 'node:test'
import assert from 'node:assert/strict'
import { refreshedDraft } from '../app/utils/noteDraft.ts'

test('refresh never upgrades a note draft to a concurrent revision', () => {
  const first = { id:'1', body:'old', revision:1 }
  const other = { ...first, body:'theirs', revision:2 }
  const known = new Set([first.id])
  assert.equal(refreshedDraft(first,'mine',[first],known),'keep')
  assert.equal(refreshedDraft(first,'mine',[other],known),'conflict')
  assert.equal(refreshedDraft(first,'mine',[],known),'conflict')
  assert.equal(refreshedDraft(first,'mine',[{...other,body:'mine'}],known),'saved')
  assert.equal(refreshedDraft('new','old',[first],known),'keep')
  assert.equal(refreshedDraft('new','old',[first,{...first,id:'2'}],known),'saved')
})
