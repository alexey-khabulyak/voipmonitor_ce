import assert from 'node:assert/strict'
import test from 'node:test'
import { changeCallWindow, fitCallWindow, resizeEdges } from '../app/utils/callWindow.ts'

const viewport = { width: 1366, height: 768 }
const initial = { left: 343, top: 100, width: 680, height: 568 }

test('window edges resize independently and opposite edges stay in place', () => {
  for (const edge of resizeEdges) {
    const rect = changeCallWindow(initial, edge, 45, 70, viewport)
    assert.equal(rect.left, initial.left + (edge.includes('w') ? 45 : 0))
    assert.equal(rect.top, initial.top + (edge.includes('n') ? 70 : 0))
    assert.equal(rect.left + rect.width, initial.left + initial.width + (edge.includes('e') ? 45 : 0))
    assert.equal(rect.top + rect.height, initial.top + initial.height + (edge.includes('s') ? 70 : 0))
  }
})
test('moving and resizing remain bounded on desktop and small screens', () => {
  assert.deepEqual(changeCallWindow(initial,'nw',2000,2000,viewport), { left: 663, top: 388, width: 360, height: 280 })
  assert.deepEqual(changeCallWindow(initial,'se',2000,2000,viewport), { left: 343, top: 100, width: 1015, height: 656 })
  assert.deepEqual(changeCallWindow(Object.create(initial),'move',-900,900,viewport), { ...initial, left: 8, top: 188 })
  assert.deepEqual(fitCallWindow(initial,{ width: 320, height: 260 }), { left: 8, top: 12, width: 304, height: 236 })
  assert.deepEqual(fitCallWindow(initial,viewport), initial)
})
