import { summaryRange } from '../server/utils/native-report-api.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { webRequest, type SummaryParams } from '../server/utils/web-api.ts'
import { type SummaryDefinition } from '../shared/reportSchedule.ts'

const definition:SummaryDefinition={description:'Регион <West> & East',dimension:'summaryIpA',sip:'2'}
const base={user:'reader',password:'fake',task:'reportSummary'}
const params:SummaryParams={report_name:definition.description,datetime_from:'2026-03-01 00:00:00',
  datetime_to:'2026-04-01 00:00:00',force:false,verbose:false,dateOnlyTo:false}

test('reportSummary accepts only an explicit UTC interval within 31 days and a single output format',()=>{
  const parse=(patch:Record<string,unknown>)=>webRequest.safeParse({...base,params:{...params,...patch}})
  const result=parse({datetime_from:'2026-03-01',pdf:'1',json:'0'})
  assert.ok(result.success)
  assert.deepEqual(result.data.params,{...params,pdf:true,json:false})
  for(const patch of [{pdf:1,png:true},{html:true,json:1},{force:'true'},{report_name:''},{report_name:' East '},
    {sip:'all'},{recipients:[]},{datetime_to:'2026-04-01 00:00:01'},{datetime_from:undefined},
    {datetime_from:'2026-02-29'},{datetime_to:'2026-03-01 00:00:00'},{datetime_to:'2025-03-02'}])
    assert.equal(parse(patch).success,false)
  // A date without a time is marked for the stock-database handler, where it ends that day. A client cannot set the mark.
  const sameDay=parse({datetime_to:'2026-03-01',dateOnlyTo:false})
  assert.ok(sameDay.success)
  assert.deepEqual([sameDay.data.params.datetime_to,sameDay.data.params.dateOnlyTo],['2026-03-01 00:00:00',true])
  assert.equal(parse({datetime_to:'2026-04-01 00:00:00',dateOnlyTo:true}).data?.params.dateOnlyTo,false)
  assert.equal(summaryRange(sameDay.data.params as SummaryParams).through,'2026-03-01 23:59:59')
})
