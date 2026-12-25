import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import nodeAdapter from 'crossws/adapters/node'
import type { Peer } from 'crossws'
import { createLiveSender } from '../server/utils/live-sender.ts'

const mib = 1024*1024
test('crossws reports a held snapshot and delivers the following delta and heartbeat in order',{timeout:10000},async t=>{
  const opened = Promise.withResolvers<Peer>()
  const adapter = nodeAdapter({hooks:{open(peer){ opened.resolve(peer) }}})
  const server = createServer()
  let socket:import('node:stream').Duplex
  server.on('upgrade',(req,s,head)=>{
    socket=s
    void adapter.handleUpgrade(req,s,head)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const ws = new WebSocket('ws://127.0.0.1:'+address.port)
  t.after(()=>{ socket?.destroy(); server.close() })
  const received:string[] = []
  const done=Promise.withResolvers<void>()
  ws.onmessage = event => {
    received.push(event.data)
    if (received.length===3) done.resolve()
  }
  const peer = await opened.promise
  const send = createLiveSender(peer)
  const snapshot = 's'.repeat(2*mib)
  socket!.cork()
  try {
    send(snapshot,false,true)
    assert.ok(peer.websocket.bufferedAmount > mib)
    send('delta')
    send('ping')
  } finally { socket!.uncork() }
  await done.promise
  assert.deepEqual(received,[snapshot,'delta','ping'])
  assert.equal(peer.websocket.bufferedAmount,0)
  ws.close()
  await once(ws,'close')
})

test('snapshot allowance shrinks with drain, cannot stack, and does not change the PCAP budget',()=>{
  const websocket={bufferedAmount:0}
  const send=createLiveSender({websocket,send(data:string){websocket.bufferedAmount+=data.length}} as unknown as Peer)
  send('x'.repeat(3*mib),false,true)
  assert.throws(()=>send('x',false,true),/Slow receiver/)
  send('a'.repeat(mib))
  websocket.bufferedAmount-=mib
  send('b')
  assert.throws(()=>send('c'),/Slow receiver/)
  websocket.bufferedAmount=0
  send('ping')
  websocket.bufferedAmount=2*mib
  assert.throws(()=>send('delta'),/Slow receiver/)
  send('pcap',true)
  websocket.bufferedAmount=13*mib
  assert.throws(()=>send('pcap',true),/Slow receiver/)
})
