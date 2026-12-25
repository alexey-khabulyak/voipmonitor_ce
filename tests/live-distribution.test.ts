import test from 'node:test'
import assert from 'node:assert/strict'
import { liveDistribution, liveRoutes } from '../app/utils/liveDistribution.ts'
import { callUpdate, collectCalls } from '../server/utils/live-calls.ts'

const a = '192.0.2.1', b = '192.0.2.2', c = '8.8.8.8'
const city = { latitude:43, longitude:28, en:'City', ru:'Город' }
const rows = [
  { source:a, destination:b }, { source:a, destination:b }, { source:b, destination:a },
  { source:'', destination:c, destinationPlace:city }
]

test('IP distributions count separate legs, including missing addresses on either side', () => {
  assert.deepEqual(liveDistribution(rows,'source'),[
    { ip:a,count:2,share:50 },{ ip:'',count:1,share:25 },{ ip:b,count:1,share:25 }
  ])
  assert.equal(liveDistribution(rows,'destination')[0]?.ip,b)
  assert.deepEqual(liveDistribution([],'destination'),[])
  assert.equal(liveDistribution(rows.slice(0,2),'source')[0]?.share,100)
})

test('directional pairs retain missing endpoints, exact labels and shared subnet locations', () => {
  const net = { name:'LAN', ip:'192.0.2.0', prefix:24, color:'#225599', port:null, location:{latitude:0,longitude:10} }
  const exact = { ...net, name:'A', ip:a, prefix:32, location:undefined }
  const result = liveRoutes(rows,[net,exact,{ ...exact, port:5060, location:city }],'2026-12-01')
  assert.deepEqual(result.pairs,[{source:a,destination:b,count:2},{source:b,destination:a,count:1},{source:'',destination:c,count:1}])
  assert.equal(result.data.nodes.length,3)
  assert.equal(result.data.nodes[0]?.name,'A')
  assert.deepEqual(result.data.nodes[0]?.location,net.location)
  assert.deepEqual(result.data.nodes[1]?.location,net.location)
  assert.equal(result.data.nodes[2]?.city?.en,city.en)
  assert.equal(result.data.routes[2]?.from,null)
  assert.equal(result.data.routes[2]?.to,2)
  assert.deepEqual(liveRoutes([...rows,...rows], [net]).data,liveRoutes(rows,[net]).data)
  assert.ok(liveRoutes(rows,[]).data.nodes.slice(0,2).every(n=>!n.location))
  assert.equal(liveRoutes(rows,[{...net,ip:c,prefix:32}]).data.nodes[2]?.via,c)
})

test('local GeoIP runs once per public address per changed frame and skips deleted or unchanged rows',async () => {
  const raw = JSON.stringify([['callreference','calldate_num','caller','called','duration','connect_duration','lastSIPresponseNum','callerip','calledip'],
    ['1',1797535075,'a','b',3,0,180,a,c],['2',1797535075,'a','b',3,0,180,c,'0.0.0.0']])
  const snapshot = await collectCalls([{id:1,name:'Test'}],async()=>raw)
  const looked:string[] = []
  snapshot.locate = ip => { looked.push(ip); return city }
  const frame = callUpdate(snapshot)!
  assert.equal(frame.rows[0]?.destinationPlace,city)
  assert.equal(frame.rows[1]?.sourcePlace,city)
  assert.equal(frame.rows[1]?.destination,'')
  assert.equal(frame.rows[0]?.sourcePlace,undefined)
  assert.equal(callUpdate(snapshot,snapshot),undefined)
  assert.equal(callUpdate({...snapshot,calls:new Map()},snapshot)?.removed.length,2)
  assert.deepEqual(looked,[c])
})
