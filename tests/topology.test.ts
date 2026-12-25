import assert from 'node:assert/strict'
import test from 'node:test'
import { apiRights } from '../server/utils/permission-policy.ts'
import { topology, geometry, removeDevice } from '../shared/topology.ts'
test('network layout store is not exposed', () => {
  for (const verb of ['GET','PUT']) assert.deepEqual(apiRights('/api/network-layouts',verb,{}),null)
  assert.equal(apiRights('/api/network-layouts','DELETE',{}),null)
})
test('embedded charts retain position and series, never sampled call data', () => {
  const chart = { x: 32, y: 20, series: [{ metric:'calls', type:'area', axis:'left' }] }
  assert.deepEqual(topology.parse({ nodes:[], links:[], chart }).chart, chart)
  assert.equal(topology.safeParse({ nodes:[], links:[], chart:{ ...chart, points:[{}] } }).success, false)
})
test('topology permits parallel edges and rejects missing endpoints and loops', () => {
  const nodes = [1,2].map(id => ({ id, name: 'SIP', icon: 'server', x: id*180, y: 5 }))
  const map = topology.parse({ nodes, links: [{a:1,b:2},{a:2,b:1}] })
  const paths = geometry(map)
  assert.notEqual(paths[0], paths[1])
  for (const b of [1,3]) assert.equal(topology.safeParse({nodes,links:[{a:1,b}]}).success, false)
  removeDevice(map, 1)
  assert.deepEqual(map.links, [])
})
