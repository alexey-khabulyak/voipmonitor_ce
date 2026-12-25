import assert from 'node:assert/strict'
import test from 'node:test'
import { parseColumns, columnSettings, defaultColumns, columnLayout } from '../app/utils/cdrColumns.ts'
import { codecName } from '../app/utils/cdr.ts'

test('CDR columns restore only valid preferences and never accept custom labels', () => {
  const cols = defaultColumns().reverse()
  cols[0]!.visible = true
  cols[0]!.width = 210
  assert.deepEqual(parseColumns(columnSettings(cols)), cols)
  assert.deepEqual(parseColumns(JSON.stringify(cols.map(c => ({ ...c, label: 'x' })))), cols)
  for (const raw of ['{', '[]', JSON.stringify(cols.map(c => ({ ...c, visible: false }))),
    JSON.stringify(cols.map(c => ({ ...c, width: 0 }))), JSON.stringify(cols.map(() => cols[0]))])
    assert.deepEqual(parseColumns(raw), defaultColumns())
})
test('existing CDR layouts keep their order and widths when the direction column is introduced',()=>{
  const older=defaultColumns().filter(c=>c.key!=='direction').reverse()
  older[0]!.visible=true
  older[0]!.width=219
  const restored=parseColumns(columnSettings(older))
  assert.deepEqual(restored.filter(c=>c.key!=='direction'),older)
  const next=restored[restored.findIndex(c=>c.key==='destination')+1]
  assert.equal(next?.key,'direction')
  assert.equal(next?.visible,false)
})
test('PDD and reordered columns keep spare space in data columns and respect custom widths', () => {
  const fields = defaultColumns().filter(c => c.visible || c.key === 'progress_time').reverse()
  const layout = columnLayout(fields)
  assert.equal(layout.minimum, 1200)
  assert.deepEqual(layout.flexible, new Set(['caller', 'called']))
  fields.find(c => c.key === 'caller')!.width = 238
  assert.deepEqual(columnLayout(fields).flexible, new Set(['called']))
  const other = fields.filter(c => c.key !== 'called' && c.key !== 'caller')
  assert.deepEqual(columnLayout(other).flexible, new Set(['calldate']))
  assert.deepEqual(columnLayout([{ ...fields[0]!, width: 100 }]).flexible, new Set(['progress_time']))
})

test('CDR codecs distinguish absence, payload zero and unknown values', () => {
  assert.deepEqual([null, 0, 316, 999].map(codecName), ['—', 'PCMU', 'Opus', 'ID 999'])
})
