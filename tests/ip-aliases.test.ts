import { globalHostRows } from '../server/utils/ip-aliases.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { aliasSchema, aliasesSchema, aliasTarget, buildAliasLookup, exportAliases, importAliases,
  type IpAlias } from '../shared/ipAliases.ts'

const host: IpAlias = { name: 'SBC', ip: '192.0.2.129', prefix: 32, port: null, color: '#0174af' }
const ws = { ...host, name: 'SBC, WebSocket', port: 8080 }
const small = { ...host, ip: '192.0.2.128', prefix: 25, name: 'Branch' }
const wide = { ...host, ip: '192.0.2.0', prefix: 24, name: 'Office' }
const all = { ...host, ip: '0.0.0.0', prefix: 0, name: 'Default' }

test('IP aliases match port, host and longest prefix independently of input order', () => {
  const rows = [ws, host, small, wide, all]
  for (const list of [rows, [...rows].reverse()]) {
    const lookup = buildAliasLookup(list)
    assert.equal(lookup('192.0.2.129', 8080), ws)
    assert.equal(lookup('192.0.2.129:8080'), ws)
    assert.equal(lookup('192.0.2.129:5060'), host)
    assert.equal(lookup('192.0.2.129'), host)
    assert.equal(lookup('192.0.2.128'), small)
    assert.equal(lookup('192.0.2.255:65535'), small)
    assert.equal(lookup('192.0.2.127'), wide)
    assert.equal(lookup('255.255.255.255'), all)
    for (const bad of [null, '', '—', 'invalid', '::1', '999.1.1.1']) assert.equal(lookup(bad), undefined)
  }
  assert.equal(buildAliasLookup([ws])('192.0.2.129:5060'), undefined)
  assert.equal(buildAliasLookup([small])('192.0.2.127'), undefined)
})

test('aliases require canonical networks and unique targets, allow different ports and repeated names', () => {
  assert.equal(aliasTarget(ws), '192.0.2.129:8080')
  assert.equal(aliasTarget(wide), '192.0.2.0/24')
  assert.equal(aliasTarget(host), host.ip)
  for (const row of [{ ...small, port: 5060 }, { ...small, ip: host.ip }, { ...host, prefix: 33 },
    { ...host, name: '=2+2' }, { ...host, name: '  ' }, { ...host, color: 'url(any)' },
    { ...ws, port: 0 }, { ...ws, port: 65536 }, { ...host, ip: '123' }]) {
    assert.equal(aliasSchema.safeParse(row).success, false)
  }
  assert.ok(aliasesSchema.safeParse({ revision: 1, rows: [host, ws, { ...ws, port: 5060 }] }).success)
  assert.ok(!aliasesSchema.safeParse({ revision: 1, rows: [host, { ...host, name: 'Other' }] }).success)
})

test('alias CSV round trips UTF-8, commas, empty ports and /0 without accepting partial imports', () => {
  const rows = [ws, wide, all, { ...host, name: 'Станция 1' }]
  assert.deepEqual(importAliases(exportAliases(rows)), rows)
  assert.throws(() => importAliases(exportAliases(rows) + 'oops'))
  assert.throws(() => importAliases('name,ip,prefix,port,color\n=x,192.0.2.1,32,,#ffffff'))
  assert.throws(() => importAliases('name,ip,prefix,port,color\n'))
})

test('native views use only unbound GUI hosts and never substitute a local alias',()=>{
  const entry={id:1,name:'Node',ip:'192.0.2.3',mask:24,color:'',sensors:[],port:null,supported:true}
  const rows=globalHostRows([entry,{...entry,sensors:[1]},{...entry,supported:false},{...entry,port:5060}])
  assert.equal(rows.length,1)
  assert.equal(buildAliasLookup(rows)('192.0.2.45')?.name,'Node')
})
