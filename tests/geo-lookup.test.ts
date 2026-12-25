import test from 'node:test'
import assert from 'node:assert/strict'
import { canVisit, type Identity } from '../shared/access.ts'
import { apiRights } from '../server/utils/permission-policy.ts'
import { geoLookup, geoQuery } from '../shared/geoLookup.ts'
import { callMapData } from '../shared/callMap.ts'
import { atlasPolygons, atlasRoute } from '../shared/atlas.ts'

test('world map keeps both parts of a dateline island without a line across the globe', () => {
  const ring = [[179, 1], [-180, 1], [-179, 2], [-180, 3], [179, 3], [179, 1]]
  const pieces = atlasPolygons([ring])
  assert.equal(pieces.length, 2)
  for (const [part] of pieces) {
    assert.deepEqual(part![0], part!.at(-1))
    const lng = part!.map(p => p[0]!)
    assert.equal(Math.max(...lng) - Math.min(...lng), 1)
  }
  const ordinary = [[[0,0],[1,1],[0,2],[0,0]]]
  assert.deepEqual(atlasPolygons(ordinary), [ordinary])
})

test('SIP and RTP routes cross the nearest map edge in either direction',()=>{
  const a={latitude:10,longitude:179}, b={latitude:16,longitude:-178}
  const east=atlasRoute(a,b,0.5)
  assert.deepEqual(east.segments,[[[10,179],[12,180]],[[12,-180],[16,-178]]])
  assert.deepEqual(east.arrow,[13,-179.5])
  assert.equal(east.angle,Math.atan2(-6,3))
  const west=atlasRoute(b,a,0.75)
  assert.deepEqual(west.segments,[[[16,-178],[12,-180]],[[12,180],[10,179]]])
  assert.deepEqual(west.arrow,[11.5,179.75])
  assert.equal(west.angle,Math.atan2(6,-3))
  assert.deepEqual(atlasRoute(a,{...b,longitude:160},0.5).segments,[[[10,179],[16,160]]])
  assert.deepEqual(atlasRoute({...a,longitude:180},b,0.5).segments,[[[10,-180],[16,-178]]])
  assert.deepEqual(atlasRoute({...a,longitude:180},{...b,longitude:-180},0.5).segments,[[[10,180],[16,180]]])
})

const query = (addresses: string) => geoQuery.parse({ addresses })
const subnet = { ip: '10.0.0.0', prefix: 24, port: null, color: '#1551ac', name: 'Lab',
  location: { latitude: 0, longitude: 0 } }

test('GeoIP accepts a bounded list of IPv4 endpoints and deduplicates in input order', () => {
  assert.deepEqual(query(' 10.1.1.1:1,10.1.1.1\n10.1.1.1:1\t10.1.1.1:65535 ').addresses,
    [1, null, 65535].map(port => ({ address: '10.1.1.1', port })))
  assert.equal(query('1.1.1.1 '.repeat(100)).addresses.length, 1)
  for (const addresses of ['', ' , ', '0.0.0.0', 'test.local', '::1', '1.1.1.1/24', '1.1.1.500', '1.1.1.1 '.repeat(101),
    ' '.repeat(4096) + '1.1.1.1', ...['', '0', '-1', '+3', '4.5', '0001', '65536', '1:2'].map(p => '8.8.8.8 1.1.1.1:' + p)])
    assert.throws(() => query(addresses))
  assert.equal(geoQuery.safeParse({ addresses: '1.1.1.1', file: 'custom' }).success, false)
})

test('GeoIP and CDR share coordinates, independent alias names and port overrides', () => {
  const aliases = [subnet, { ...subnet, name: 'PBX', ip: '10.0.0.2', prefix: 32, location: undefined },
    { ...subnet, name: 'Edge', ip: '8.8.8.8', prefix: 32, port: 5060 }]
  const sip = { source: '10.0.0.2', sport: 5060, destination: '8.8.8.8', dport: 5060 }
  const stream = { ...sip, sport: 5000, dport: 5001 }
  const requests: string[] = []
  const locate = (address: string) => {
    requests.push(address)
    return { latitude: 1, longitude: 2, en: 'Town', ru: 'Город' }
  }
  const date = '2026-12-01'
  const result = geoLookup(query('10.0.0.2:5060 8.8.8.8:5060 10.0.0.2:5000 8.8.8.8:5001'), aliases, locate, date)
  assert.deepEqual(requests, ['8.8.8.8'])
  assert.deepEqual(result, { ...callMapData(sip, [stream], [], aliases, locate, date), routes: [] })
  assert.equal(result.nodes[0]?.name, 'PBX')
  assert.equal(result.nodes[0]?.via, '10.0.0.0/24')
  assert.equal(result.nodes[1]?.via, '8.8.8.8:5060')
  assert.equal(result.nodes[3]?.city?.ru, 'Город')
})

test('GeoIP keeps manual positions and distinguishes missing public and private results', () => {
  const { nodes } = geoLookup(query('10.0.0.1 192.168.1.1 1.1.1.1'), [subnet], () => undefined, null)
  assert.deepEqual(nodes.map(n => [n.public, n.location]), [[false, subnet.location], [false, undefined], [true, undefined]])
})

test('GeoIP requires unscoped directory reading without masking and only accepts POST', () => {
  const path = '/api/directories/geoip'
  const identity: Identity = { id: 'x', name: 'tester', pending: false, grants: ['directories'] }
  assert.ok(canVisit(identity, '/geoip'))
  assert.ok(!canVisit({ ...identity, grants: ['aliases'] }, '/geoip'))
  assert.ok(!canVisit({ ...identity, numberMask: 'hidden' }, '/geoip'))
  assert.ok(!canVisit({ ...identity, restricted: true }, '/geoip'))
  assert.deepEqual(apiRights(path, 'POST', {}), ['directories'])
  assert.equal(apiRights(path, 'POST', {}, true), null)
  assert.equal(apiRights(path, 'POST', {}, false, true), null)
  for (const method of ['GET', 'PUT', 'DELETE']) assert.equal(apiRights(path, method, {}), null)
})
