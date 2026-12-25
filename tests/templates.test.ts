import assert from 'node:assert/strict'
import test from 'node:test'
import { readTemplates, serializeTemplates, templateGroups, maxGroups } from '../shared/cdrTemplates.ts'

const filters = { number: '001', sip:'2', rtpBLossMin:'0,375', rtpAMosMax:'4.5' }
const relative = {name:'Час', values:{...filters, hours:1}}
const fixed = {name:'UTC', values:{...filters, from:'2026-12-17T07:04:33Z',to:'2026-12-17T07:04:34Z'}}

test('templates retain raw values and precise periods through save and reload', () => {
  const values = [relative, fixed]
  const restored = readTemplates(serializeTemplates(values))
  assert.equal(restored.invalid, 0)
  assert.deepEqual(restored.items, values)
  const parsed = templateGroups.parse(restored.items.map(t=>t.values))
  assert.equal(parsed[0]!.rtpBLossMin,375)
  assert.equal(parsed[1]!.rtpAMosMax,45)
  assert.equal(parsed[0]!.number,'001')
})
test('malformed items, duplicate names and sensitive fields are never applied or serialized', () => {
  for (const raw of ['null','{}','[','[null]']) assert.equal(readTemplates(raw).invalid,1)
  const bad = [
    { ...relative, name:' час ' }, { name:'  ', values:fixed.values },
    ...[{dtmfSequence:'12#'}, {hours:0}, {page:3}, {sort:'ID'}, {from:fixed.values.from},
      {sip:'bad'}, {rtpA:'absent'}, {unknown:'value'}, {rtpBLossMin:375}]
      .map(params=>({name:'Bad',values:{...relative.values,...params}})),
  ]
  const recovered=readTemplates(JSON.stringify([relative,...bad,fixed]))
  assert.deepEqual(recovered.items,[relative,fixed])
  assert.equal(recovered.invalid,bad.length)
  assert.throws(()=>serializeTemplates([{name:'DTMF',values:{...relative.values, ...{dtmfSequence:'12#'}}}]))
  for(const payload of [[],Array(maxGroups+1).fill(relative.values),[filters],[{...filters,dtmfSequence:'123',hours:1}]])
    assert.equal(templateGroups.safeParse(payload).success,false)
})
