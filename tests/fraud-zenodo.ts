// Optional offline check against Zenodo 13254389, dataset_2.zip. No phone IDs in output.
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fraudReading, type FraudCall } from '../server/utils/fraud.ts'
import { alertRule, assessAlert } from '../shared/alerts.ts'

if (!process.argv[2]) throw Error('Usage: node tests/fraud-zenodo.ts <dataset_2.zip>')
const file=resolve(process.argv[2])
const hash=createHash('sha256')
for await (const chunk of createReadStream(file)) hash.update(chunk)
assert.equal(hash.digest('hex'),'9c1ce430f280da849b6b5516a7ea108130f0419d68b44f4a7f7e5f82e71bcecf')

// Compare whole, non-overlapping windows. A blocklist is a reference signal,
// not a verdict on each call. Exclude ambiguous negatives from the denominator.
function experiment(minutes:5|10,threshold:number) {
  const rule=alertRule.parse({name:'Sequential',metric:'fraudSequential',enabled:true,recipients:[],
    mailLanguage:'en',side:'rtpA',comparison:'gt',threshold,minutes,minimum:1,sip:'all',exclude:''})
  const stats={minutes,threshold,windows:0,overLimit:0,peak:0,alarms:0,
    negative:0,negativeAlarms:0,positive:0,positiveAlarms:0,unknown:0,unknownAlarms:0,
    destinationsAboveLimit:{unlisted:0,blocked:0,unknown:0}}
  let index=-1,blocked=false,unknown=false
  const rows:FraudCall[]=[]
  // An alarm and a blocked call in the same interval may concern different numbers.
  const destinations=new Map<string,{count:number,blocked:boolean,unknown:boolean}>()
  function flush() {
    if (!rows.length) return
    stats.windows++
    if (rows.length>50000) stats.overLimit++
    else {
      const reading=fraudReading(rule,rows)
      const alarm=Number(assessAlert(rule,(index+1)*minutes*60000,reading).status==='alarm')
      stats.peak=Math.max(stats.peak,reading.value!)
      let exceeded=false
      for(const entry of destinations.values()) {
        if(entry.count<=threshold) continue
        exceeded=true
        stats.destinationsAboveLimit[entry.blocked?'blocked':entry.unknown?'unknown':'unlisted']++
      }
      assert.equal(Number(exceeded),alarm)
      stats.alarms+=alarm
      if (blocked) { stats.positive++; stats.positiveAlarms+=alarm }
      else if (unknown) { stats.unknown++; stats.unknownAlarms+=alarm }
      else { stats.negative++; stats.negativeAlarms+=alarm }
    }
    blocked=unknown=false
    rows.length=0
    destinations.clear()
  }
  function add(minute:number,row:FraudCall,result:string) {
    const next=Math.floor(minute/minutes)
    if (next!==index) { flush(); index=next }
    rows.push(row)
    const entry=destinations.get(row.called!)??{count:0,blocked:false,unknown:false}
    entry.count++
    if(result==='001') entry.blocked=blocked=true
    else if(result!=='000') entry.unknown=unknown=true
    destinations.set(row.called!,entry)
  }
  return {add,flush,stats}
}

const checks=[experiment(5,50),experiment(10,100)]
const child=process.platform==='win32' ? spawn('tar.exe',['-xOf',file]) : spawn('unzip',['-p',file])
const exit=new Promise<number|null>((done,fail)=>child.on('error',fail).on('close',done))
const lines=createInterface({input:child.stdout,crlfDelay:Infinity})
let day=0,previous=1440,total=0
for await (const line of lines) {
  if (line==='ANumber,BNumber,DateTime,Action,Result,CountryCode') {
    day++
    previous=1440
    continue
  }
  const [,called,date,,result]=line.split(',')
  if (!called || !date || !result || !/^201906\d{8}$/.test(date) || Number(date.slice(6,8))!==day)
    throw Error('Invalid input row '+(total+1))
  const minute=Number(date.slice(8,10))*60+Number(date.slice(10,12))
  assert.ok(minute<=previous && minute<1440)
  previous=minute
  const row={called,caller:null,price:null,currency:null}
  for(const check of checks) check.add((day-1)*1440+minute,row,result)
  total++
}
assert.equal(await exit,0)
assert.equal(day,30)
assert.equal(total,32879670)
for(const check of checks) {
  check.flush()
  assert.equal(check.stats.windows,day*1440/check.stats.minutes)
  console.log(check.stats)
}
