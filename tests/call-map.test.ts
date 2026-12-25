import test from 'node:test'
import assert from 'node:assert/strict'
import { callMapData, isPublicIp } from '../shared/callMap.ts'
import { aliasCsvHeader, exportAliases, importAliases, parseCoordinates } from '../shared/ipAliases.ts'
import { geoPlace } from '../server/utils/geoip.ts'
import { visibleAliases } from '../server/utils/ip-aliases.ts'

const location = { latitude: 0, longitude: 0 }
const alias = { ip: '10.0.0.1', prefix: 32, port: null, color: '#2161bf', name: 'Lab', location }
const sip = { source: alias.ip, sport: 5060, destination: '8.8.8.8', dport: 5061 }

test('GeoIP excludes internal, reserved and malformed IPv4 addresses', () => {
  for (const ip of ['10.0.0.1', '0.0.0.0', '127.0.0.1', '192.168.10.1', '100.80.0.1', '172.31.255.255',
    '169.254.1.1', '192.0.2.9', '198.51.100.1', '203.0.113.1', '224.0.0.5', '255.255.255.255', '::1', '8.999.0.0'])
    assert.equal(isPublicIp(ip), false, ip)
  for (const ip of ['172.32.0.1', '100.128.0.1', '8.8.8.8']) assert.ok(isPublicIp(ip))
  assert.equal(geoPlace(null, '8.8.8.8'), undefined)
})

test('map preserves direction and deduplicates endpoints, with unordered proxy nodes', () => {
  const lookups: string[] = []
  const data = callMapData(sip, [{ source: sip.destination, sport: sip.dport, destination: alias.ip, dport: 12000 }],
    ['10.0.0.9', '10.0.0.9', '0.0.0.0'], [
      { ...alias, prefix: 24, ip: '10.0.0.0', location: { latitude: 2, longitude: 3 } }, alias,
      { ...alias, location: undefined, port: 5060, name: 'Proxy' },
    ], ip => { lookups.push(ip); return { latitude: 55, longitude: 37, en: 'Moscow', ru: 'Москва' } }, '2026-12-01')
  assert.deepEqual(lookups, ['8.8.8.8'])
  assert.deepEqual(data.routes, [{ kind: 'SIP', from: 0, to: 1 }, { kind: 'RTP', from: 1, to: 2 },
    { kind: 'proxy', from: 3, to: null }])
  assert.equal(data.nodes.length, 4)
  assert.equal(data.nodes[0]?.name, 'Proxy')
  assert.deepEqual(data.nodes[0]?.location, location)
  assert.equal(data.nodes[0]?.via, alias.ip)
  assert.equal(data.nodes[1]?.city?.ru, 'Москва')
  assert.equal(data.nodes[3]?.via, '10.0.0.0/24')
})

test('masked maps skip the alias registry entirely and retain public GeoIP and routes', async () => {
  const geo = { latitude: 55, longitude: 37, en: 'Moscow', ru: 'Москва' }
  const read = () => ({ revision: 1, rows: [alias, { ...alias, ip: sip.destination, port: sip.dport }] })
  const normal = callMapData(sip, [], [], read().rows, () => geo, null)
  assert.equal(normal.nodes[0]?.name, alias.name)
  assert.deepEqual(normal.nodes[1]?.location, location)
  for (const numberMask of ['last2','last4','hidden'] as const) {
    const {rows:aliases} = await visibleAliases(null as never,{id:'gui:7',provider:'voipmonitor',name:'user',grants:['aliases'],pending:false,numberMask})
    const masked = callMapData(sip, [], [], aliases, () => geo, null)
    assert.deepEqual(masked.routes, normal.routes)
    assert.deepEqual(JSON.parse(JSON.stringify(masked.nodes)), [
      { address: alias.ip, port: 5060, public: false },
      { address: sip.destination, port: 5061, public: true, location: { latitude: 55, longitude: 37 },
        city: { en: geo.en, ru: geo.ru } },
    ])
  }
})

test('explicit port coordinates override public locations and unmapped endpoints stay unpositioned', () => {
  const data = callMapData(sip, [], [], [{ ...alias, ip: sip.destination, port: sip.dport }],
    () => assert.fail('unexpected lookup'), null)
  assert.equal(data.nodes[1]?.via, '8.8.8.8:5061')
  assert.equal(data.nodes[0]?.location, undefined)
  assert.deepEqual(callMapData({ ...sip, source: null, destination: '0.0.0.0' }, [], [], [], () => undefined, null),
    { nodes: [], routes: [], database: null })
})

test('IP Lookup legacy CSV, coordinates round trip and validation', () => {
  const row = 'Lab,10.0.0.1,32,,#2161bf'
  const legacy = importAliases('name,ip,prefix,port,color\n' + row)
  assert.equal(legacy[0]?.location, undefined)
  assert.deepEqual(importAliases(exportAliases([alias, ...legacy])), [alias, ...legacy])
  assert.deepEqual(parseCoordinates('-90', '180').data, { latitude: -90, longitude: 180 })
  assert.equal(parseCoordinates('52,52', '13.4').data?.latitude, 52.52)
  for (const suffix of ['', ',0,', ',,2', ',91,80', ',0,-181', ', , ', ',+1,NaN', ',0x10,0'])
    assert.throws(() => importAliases(aliasCsvHeader + '\n' + row + suffix))
})
