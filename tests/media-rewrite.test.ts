import test from 'node:test'
import assert from 'node:assert/strict'
import { capture, Invalid, merge, Unsupported } from '../ops/media/capture.ts'
import { AddressMap, redactMedia, rewriteFrame } from '../ops/media/rewrite.ts'
import { controlBlocks } from '../ops/media/metrics.ts'
import { control, datagram, frame, header, words } from './media-fixtures.ts'

const ranges = [{size:1,source:1,base:0xcb007109,span:1},{size:256,source:0,base:0xc6336400,span:256}]
function rewrite(...inputs: [Buffer,boolean][]) {
  const map = new AddressMap(ranges)
  const sources = inputs.map(([records,sip]) => ({ data:[header,records],sip }))
  return [...capture(merge(sources,(record,sip) => rewriteFrame(record,sip,map))).packets]
}
function verify(record: Buffer, offset = 14) {
  function valid(data: Buffer) {
    let total = 0
    data.forEach((value,i) => { total += value*(i%2 ? 1 : 256) })
    assert.equal(total%65535,0)
  }
  const packet = record.subarray(16)
  const ip = packet.subarray(offset,offset+20), udp = packet.subarray(offset+20)
  assert.deepEqual(packet.subarray(0,12),Buffer.alloc(12))
  assert.deepEqual(ip.subarray(12),words(0xcb007109,0xc6336402))
  assert.equal(ip.readUInt16BE(2),udp.length+20)
  assert.equal(udp.readUInt16BE(4),udp.length)
  assert.notEqual(udp.readUInt16BE(6),0)
  valid(ip)
  valid(Buffer.concat([ip.subarray(12),Buffer.from([0,17]),udp.subarray(4,6),udp]))
  return udp.subarray(8)
}

test('SIP and SDP replacement updates byte lengths and checksums, preserves VLAN and time order', () => {
  const body = 'v=0\r\no=- 1 1 IN IP4 0.0.0.1\r\ns=Тест\r\nc=IN IP4 0.0.0.2\r\na=rtcp:3010 IN IP4 192.0.2.77\r\n'
  const msg = Buffer.from('INVITE sip:101@0.0.0.1:5060 SIP/2.0\r\nVia: SIP/2.0/UDP 0.0.0.2:5012\r\n'+
    'Authorization: Digest username="private"\r\nCall-ID: lab@0.0.0.2\r\nc: application/sdp\r\nl: '+Buffer.byteLength(body)+'\r\n\r\n'+body)
  const packet = Buffer.concat([Buffer.alloc(12,77),words(0x88a80005,0x81000002),datagram(msg).subarray(12),Buffer.from('padding')])
  const audio = words(0x806f0001,2,3)
  const rows = rewrite([frame(2,packet),true],[frame(1,datagram(Buffer.concat([audio,Buffer.from('voice')]))),false])
  assert.deepEqual(rows.map(row => row.time),[10000001,10000002])
  assert.deepEqual(verify(rows[0]!.record),Buffer.concat([audio,Buffer.alloc(5)]))
  const [head,sdp] = verify(rows[1]!.record,22).toString().split('\r\n\r\n')
  assert.ok(head!.includes('101@203.0.113.9:5060'))
  assert.ok(head!.includes('lab@198.51.100.2'))
  assert.ok(head!.includes('Content-Length: '+Buffer.byteLength(sdp!)))
  assert.equal(sdp,'v=0\r\no=- 1 1 IN IP4 203.0.113.9\r\ns=Тест\r\nc=IN IP4 198.51.100.2\r\na=rtcp:3010 IN IP4 0.0.0.0\r\n')
  for (const token of ['private','0.0.0.2','0.0.0.1','padding','192.0.2.77']) assert.ok(!rows[1]!.record.includes(token))
})

const rr = control(201,0,words(0))
test('responses, compound RTCP and RTP extensions are rewritten', () => {
  const response = Buffer.from('SIP/2.0 200 OK\r\nVia: SIP/2.0/UDP 0.0.0.2;received=0.0.0.1\r\n\r\n')
  const sdes = control(202,1,Buffer.from('abcd\x01\x070.0.0.2\0\0\0'))
  const rtp = Buffer.concat([words(0x90600002,0x1234567,0x1010101,0xbede0002),Buffer.from('0.0.0.1!voice')])
  const out = rewrite([frame(3,datagram(response)),true],
    [Buffer.concat([frame(4,datagram(Buffer.concat([rr,sdes]))),frame(5,datagram(rtp))]),false])
  assert.ok(verify(out[0]!.record).includes('198.51.100.2;received=203.0.113.9'))
  assert.ok(!verify(out[1]!.record).includes('0.0.0.2'))
  assert.deepEqual(verify(out[2]!.record),Buffer.concat([Buffer.from([128]),rtp.subarray(1,12),Buffer.alloc(rtp.length-12)]))
})

test('unsupported and malformed packets never fall back to originals', () => {
  const line = 'SIP/2.0 200 OK\r\n'
  const good = datagram(Buffer.from(line+'Content-Length: 0\r\n\r\n'))
  const reject = (packet: Buffer,sip: boolean) => assert.throws(() => rewrite([packet,sip]),
    e => e instanceof Invalid || e instanceof Unsupported)
  for (const [offset,value] of [[13,1],[14,0x46],[20,32],[21,1],[23,6],[39,7]] as const) {
    const bad = Buffer.from(good)
    bad[offset] = value
    reject(Buffer.concat([frame(0,good),frame(1,bad)]),true)
  }
  for (const bad of ['l: 9\r\n\r\n','l: 0\r\nContent-Length: 0\r\n\r\n','Content-Encoding: gzip\r\n\r\n',
    ' From: private\r\n\r\n','From: <sip:10@[2001:db8::1]>\r\n\r\n','Content-Type: text/plain\r\n\r\nprivate',
    'Via: SIP/2.0/UDP 010.1.1.1\r\n\r\n']) reject(frame(1,datagram(Buffer.from(line+bad))),true)
  for (const broken of [frame(1,good,999),frame(1,good.subarray(0,-1)),frame(1,good).subarray(0,-2)])
    assert.throws(() => rewrite([broken,true]),Invalid)
  for (const data of [Buffer.from('not RTP'),Buffer.from([128,96]),words(0x80cc0000),words(0x90600000,0,0)])
    reject(frame(1,datagram(data)),false)
})

test('a replacement cannot expose another original IP in either order', () => {
  for (const [a,b] of [[1,0xcb007109],[0xcb007109,1]] as const) {
    const map = new AddressMap(ranges)
    map.address(a)
    assert.throws(() => map.address(b),Unsupported)
  }
})

test('control packets keep sources and strip descriptions and reasons', () => {
  const sdes = control(202,2,Buffer.from('ABCD\x01\x03sip\0\0\0EFGH\x01\x070.0.0.1\0\0\0'))
  const bye = control(203,1,Buffer.from('EFGH\x070.0.0.2'))
  const result = redactMedia(Buffer.concat([rr,sdes,bye]))
  const expected = control(202,2,Buffer.from('ABCD\x01\x0841424344\0\0EFGH\x01\x0845464748\0\0'))
  assert.deepEqual(result,Buffer.concat([rr,expected,control(203,1,Buffer.from('EFGH'))]))
  assert.deepEqual(controlBlocks(result).reports,controlBlocks(rr).reports)
  for (const data of [control(202,1,Buffer.from('ABCD')),control(202,1,Buffer.from('ABCD\x01\x04xy')),
    control(203,2,Buffer.from('ABCD'))]) assert.throws(() => redactMedia(data),Invalid)
})

test('glued addresses use known hosts, configured ranges or redaction on the very first packet', () => {
  const body = 'v=0\r\no=- 1 1 IN IP4 0.0.0.2\r\ns=x\r\nc=IN IP4 0.0.0.2\r\n'
  const msg = Buffer.from('INVITE sip:101@0.0.0.1:5060 SIP/2.0\r\nVia: SIP/2.0/UDP 0.0.0.2:5012;branch=z9hG4bK123450.0.0.2\r\n'+
    'Call-ID: 17028938450.0.0.2\r\nUser-Agent: Phone 2021.10.0.5\r\nc: application/sdp\r\nl: '+Buffer.byteLength(body)+'\r\n\r\n'+body)
  const [row] = rewrite([frame(1,datagram(msg)),true])
  const text = verify(row!.record).toString('latin1')
  assert.match(text,/branch=z9hG4bK12345198\.51\.100\.2\r\n/)
  assert.match(text,/Call-ID: 1702893845198\.51\.100\.2\r\n/)
  // A version string that matches no address of the capture is not one.
  assert.match(text,/User-Agent: Phone 2021\.10\.0\.5\r\n/)
  assert.doesNotMatch(text,/0\.0\.0\.2/)
  const map = new AddressMap(ranges)
  // Before the address is known the valid suffix 90.0.0.2 is ambiguous.
  assert.equal(map.unglue('tag=99990.0.0.2'),'tag=0.0.0.0')
  assert.equal(map.unglue('tag=99990.0.0.3'),'tag=0.0.0.0')
  assert.equal(map.unglue('tag=9000.0.0.3'),'tag=900198.51.100.3')
  assert.equal(map.unglue('branch=z9hG4bK1234510.0.0.5'),'branch=z9hG4bK0.0.0.0')
  assert.equal(map.unglue('Call-ID: 2021.10.0.5'),'Call-ID: 0.0.0.0')
  const unseen = Buffer.from('SIP/2.0 200 OK\r\nVia: SIP/2.0/UDP 0.0.0.1;branch=z9hG4bK1234510.0.0.5\r\n\r\n')
  const [clean] = rewrite([frame(1,datagram(unseen)),true])
  assert.doesNotMatch(verify(clean!.record).toString(), /10\.0\.0\.5/)
  map.replace('0.0.0.2')
  assert.equal(map.unglue('tag=99990.0.0.2'),'tag=9999198.51.100.2')
})

function rewrittenSip(fields:string) {
  const msg=Buffer.from('SIP/2.0 200 OK\r\n'+fields+'\r\nContent-Length: 0\r\n\r\n')
  const [row]=rewrite([frame(1,datagram(msg)),true])
  return verify(row!.record).toString()
}

test('SIP product versions survive IP replacement without exempting the rest of the header',()=>{
  for(const product of ['Phone 1.2.3.4','Phone 1.2.3.4.5','Phone/1.0.0.0.0','Model/1.2.3.455.6','Model/1.2.3.4.56789',
    'PBX/2026.1.2.3.4','Phone/01.02.03.04','Phone 2021.10.0.5']) {
    const result=rewrittenSip('User-Agent: '+product+' (ip=192.0.2.77)\r\nSERVER: '+product+' host=0.0.0.2')
    assert.ok(result.includes('User-Agent: '+product+' (ip=0.0.0.0)\r\n'),product)
    assert.ok(result.includes('SERVER: '+product+' host=198.51.100.2\r\n'),product)
  }
})

test('an address takes precedence over a possible version in SIP product headers',()=>{
  for(const [source,target] of [['Phone 0.0.0.1','Phone 203.0.113.9'],['PBX/0.0.0.3','PBX/198.51.100.3'],
    ['Phone 192.0.2.77','Phone 0.0.0.0'],['192.0.2.44','0.0.0.0'],['Phone 192.0.2.44:5060','Phone 0.0.0.0:5060'],
    ['Phone/2.1 (192.0.2.44)','Phone/2.1 (0.0.0.0)'],['Phone ip=192.0.2.44','Phone ip=0.0.0.0'],
    ['IP 192.0.2.44','IP 0.0.0.0'],['Device 9192.0.2.77','Device 0.0.0.0']]) {
    const result=rewrittenSip('User-Agent: '+source+'\r\nVia: SIP/2.0/UDP 192.0.2.77')
    assert.ok(result.includes('User-Agent: '+target+'\r\n'),source)
    assert.doesNotMatch(result,/192\.0\.2\./)
  }
  const map=new AddressMap([{size:65536,source:0x0a010000,base:0x0a010100,span:256}])
  assert.equal(map.version('10.1.1.123'),'0.0.0.0')
  assert.ok(rewrittenSip('X-Version: Phone 1.2.3.4').includes('X-Version: Phone 0.0.0.0'))
})

test('text MAC addresses are cleared without accepting IPv6 or breaking nearby SIP addresses',()=>{
  const text=rewrittenSip('User-Agent: Phone 10:22:33:44:55:66\r\nX-MAC:aA:bB:00:11:22:FF\r\n'+
    'Server: Device/1.2.3.4 (mac=01:02:03:04:05:06 ip=0.0.0.1)')
  assert.equal(text.match(/00:00:00:00:00:00/g)?.length,3)
  assert.ok(text.includes('Device/1.2.3.4 (mac=00:00:00:00:00:00 ip=203.0.113.9)'))
  for(const address of ['[2001:db8::1]','::1','::aa:bb:cc:dd:ee:ff','aa:bb:cc:dd:ee:ff::',
    '01:02:03:04:05:06:07:08','aa:bb:cc:dd:ee:ff:192.0.2.12']) {
    assert.throws(()=>rewrittenSip('User-Agent: Phone 10:22:33:44:55:66 ('+address+')'),Unsupported)
  }
})

test('snaplen keeps the fixed RTP header only, with fresh lengths, addresses and checksums',()=>{
  const rtp=words(0xb16f0001,960,14) // padding, extension and one CSRC, all outside the fixed header
  const full=datagram(Buffer.concat([rtp,Buffer.alloc(64,77)]))
  for (const n of [54,58,80]) {
    const record=frame(0,full.subarray(0,n),full.length)
    const [row]=rewrite([record,false])
    assert.deepEqual(verify(row!.record),words(0x806f0001,960,14))
    assert.equal(row!.record.readUInt32LE(12),54)
    assert.equal(row!.record.readUInt32LE(8),54)
    assert.throws(()=>rewrite([record,true]),Invalid)
  }
  const rtcp=datagram(control(200,0,words(7,0,0,0,54,6)))
  for(const record of [frame(0,rtcp.subarray(0,54),rtcp.length),frame(0,full.subarray(0,53),full.length),
    frame(0,full.subarray(0,54),full.length-1)]) assert.throws(()=>rewrite([record,false]),Invalid)
  full.writeUInt16BE(20,38)
  assert.throws(()=>rewrite([frame(0,full.subarray(0,54),full.length),false]),Invalid)
})
