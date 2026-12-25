import assert from 'node:assert/strict'
import test from 'node:test'
import { callFragment, callIdentity, markerFragments, defaultQuery, parseJournalLink, viewFragment } from '../shared/cdrLinks.ts'

const key = { ID: '18446744073709551615', calldate: '2026-12-17 10:46:43' }
const fixed = { from: '2026-12-17T10:46:43Z', to: '2026-12-17T10:46:44Z', number: '+007', sip: '2' }
const a = { ...fixed, callerName: 'Алёна #1 / % &', rtpAMosMin: '4,1', rtpBLossMin: '0.375' }
const b = { number: '', sip: 'all', hours: 24, dtmfMin: '2' }
const combined = { ...defaultQuery, hours: -1, size: 10, page: 6, sort: 'payload' as const, dir: 'asc' as const }
const make = (data: unknown) => '#v1-' + Buffer.from(JSON.stringify(data)).toString('base64url')

test('journal links preserve raw filters, independent periods, Unicode, sort, page and full CDR key', () => {
  assert.equal(viewFragment(defaultQuery, []), '')
  assert.equal(callFragment(key), '#cdr-18446744073709551615-20261217104643')
  assert.deepEqual(parseJournalLink(callFragment(key))?.call, key)
  const viewHash = viewFragment(combined, [a,b])
  assert.deepEqual(parseJournalLink(callFragment(key, viewHash)), { query:combined, groups:[a,b], call:key, viewHash })
  const exact = { ...a, page: 1, size: 25, sort: 'ID' as const, dir: 'desc' as const }
  assert.deepEqual(parseJournalLink(viewFragment(exact, []))?.query, exact)
})
test('no DTMF sequences in decoded history, including nested groups', () => {
  const secret = { dtmfSequence: '91#2' }
  const hash = viewFragment({ ...combined, ...secret }, [{ ...b, ...secret }])
  const payload = JSON.parse(Buffer.from(hash.slice(4), 'base64url').toString('utf8'))
  assert.deepEqual(payload, { query:combined, groups:[b], omitted:true })
  assert.equal(parseJournalLink(hash)?.omitted, true)
  assert.equal(parseJournalLink(make({ query:{ ...defaultQuery, ...secret } })), null)
  assert.equal(parseJournalLink(make({ query:combined, groups:[{...b,...secret}] })), null)
})
test('fractional links retain every sensor digit while indicators match the precision of the UI store', () => {
  const viewHash = viewFragment(combined,[a,b])
  for (const fraction of ['.0','.000','.120','.120000','.120001','.999999']) {
    const call = { ...key, calldate:key.calldate + fraction }
    const stored = { ...key, calldate:call.calldate.padEnd(26,'0') }
    assert.deepEqual(parseJournalLink(callFragment(call,viewHash))?.call,call)
    assert.equal(callIdentity(stored),callIdentity(call))
    assert.deepEqual(markerFragments([call],[stored]),[callFragment(call)])
  }
  assert.equal(callIdentity(key), callIdentity({...key,calldate:key.calldate+'.000000'}))
  for (const tail of ['.1234567','.12Z','.','.2/3','.1\n']) assert.equal(parseJournalLink(callFragment(key)+tail),null)
})

test('invalid links cannot inject conditions, change the API path or open ambiguous CDRs', () => {
  for (const hash of ['#cdr-0-20260101000000','#cdr-1-20260230000000','#cdr-1-20260101240000',
    '#cdr-18446744073709551616-20261217104643','#cdr-1/pcap-20261217104643','#v1-++','#v1-e30','#v2-any',
    make({query:combined}), make({query:defaultQuery,groups:[b]}), make({query:combined,groups:Array(9).fill(a)}),
    make({query:combined,groups:[{ ...b, hours:0 }]}), make({query:defaultQuery,call:key}),
    ...[{page:0},{page:1.9},{size:9},{hours:0},{rtpAMosMax:'5.1'},{sort:'invalid'},{...fixed},{foo:'1'}]
      .map(extra=>make({query:{...defaultQuery,...extra}})),
  ]) assert.equal(parseJournalLink(hash),null,hash)
})
