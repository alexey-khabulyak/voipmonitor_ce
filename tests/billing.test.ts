import test from 'node:test'
import assert from 'node:assert/strict'
import { tariff,priceCall,tariffList } from '../shared/billing.ts'
const base=tariff.parse({name:'base',side:'customer',ip:'',currency:'EUR',price:'1',prefix:'',exact:false,normalize:true,t1:10,t2:6,peak:false,start:8,end:17,peakPrice:'0'})
const call={source:'192.0.2.1',destination:'192.0.2.2',calldate:'2026-01-01 01:00:00',connect_duration:30,called:'0042012'}
test('two billing intervals, integer rounding, unanswered and minimum charge',()=>{
  const cost=(connect_duration:number|null)=>priceCall([base],{...call,connect_duration},'customer')!
  assert.equal(cost(30).seconds,34)
  assert.equal(cost(30).amount,'0.566667')
  assert.equal(cost(1).seconds,10)
  assert.equal(cost(16).seconds,16)
  assert.equal(cost(null).amount,'0.000000')
})
test('rate by normalized prefix, exact destination, operator IP and overnight peak',()=>{
  const specific={...base,prefix:'420',name:'specific',start:21,end:8,peak:true,peakPrice:'2'}
  const fixed={...base,prefix:'+42012',name:'fixed',exact:true}
  assert.equal(priceCall([base,specific],call,'customer')?.amount,'1.133333')
  assert.equal(priceCall([fixed,base,specific],call,'customer')?.name,'fixed')
  assert.equal(priceCall([{...fixed,normalize:false}],call,'customer'),null)
  assert.equal(priceCall([{...specific,side:'operator',ip:call.destination}],call,'operator')?.name,'specific')
  assert.ok(!tariffList.safeParse([fixed,{...fixed,prefix:'0042012'}]).success)
})
