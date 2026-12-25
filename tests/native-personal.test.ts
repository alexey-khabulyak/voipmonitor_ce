import test from 'node:test'
import assert from 'node:assert/strict'
import { parseGuiTimeZone } from '../server/utils/native-cdr-period.ts'
import { preferenceScope,preferenceValue } from '../server/utils/account-preferences.ts'
import { templateEdit,visibleTemplates } from '../server/utils/native-templates.ts'
import { encodeCdrTemplate,readCdrTemplate,readChartTemplate,encodeChartTemplate } from '../server/utils/native-template-codec.ts'
import type { TemplateValues } from '../shared/cdrTemplates.ts'
import type { Identity } from '../shared/access.ts'
import { templateListSchema } from '../shared/accountTemplates.ts'

const raw=JSON.stringify({fcaller:'1001',fcallerd_type:0,fcallerd_search_type:3,flast_minutes:1440,fsipresponse:200})
const values:TemplateValues={hours:24,number:'1001',sip:'all',sipCode:'200'}
const item={name:'Test',values}
const chart=JSON.stringify({"_typeChart":"CDR","chartType":"TCH_count","title":"none","timeAxis":"TA_HOURS","typeTimeInterval":"last_24h","filters":{},"series":[{"chartType":"TCH_total","varName":"s_count_all","series":"TCHS_count_all","color":"#3377AA","sideAxis":"left","baseType":"line","fill":false,"lineType":"solid","smooth":false,"markers":false,"trend":false,"percent":false,"perMinute":false}]})
const rights={create:true,edit:true,remove:true}

test('global GUI timezone accepts a single literal and no other PHP data',()=>{
  const zone='define("TIMEZONE", "Europe/Paris");'
  assert.equal(parseGuiTimeZone("define('MYSQL_PASS','test');\n"+zone),'Europe/Paris')
  assert.equal(parseGuiTimeZone("define('TIMEZONE', 'UTC');"),'UTC')
  for(const s of ['/*\n'+zone+'\n*/','define("TIMEZONE", get_zone());',zone+'\n'+zone,
    'define("TIMEZONE", "system default");',zone+' echo 1;',zone.replace('Europe/Paris','Unknown/City')])
    assert.equal(parseGuiTimeZone(s),null)
})

test('personal unload flags and CSV fields are restricted to native users',()=>{
  const user:Identity={id:'gui:2',name:'test',provider:'voipmonitor',pending:false,grants:['calls']}
  for(const key of ['confirmClose','csvSeparator'] as const) {
    assert.ok(preferenceScope(user,key))
    assert.equal(preferenceScope({...user,provider:undefined},key),null)
    assert.equal(preferenceValue(user,key,'other'),null)
  }
  assert.equal(preferenceValue(user,'confirmClose','0'),'0')
  assert.equal(preferenceValue(user,'csvSeparator','semicolon'),'semicolon')
})

test('stock CDR templates round trip relative periods, both parties, search types and SIP endpoint fields',()=>{
  assert.deepEqual(readCdrTemplate('Test',raw),item)
  for(const v of [values,{...values,number:'',callerRule:'100%',calledRule:'200%',sourceIp:'192.0.2.1',destinationPort:'5060'},
      {...values,number:'',numberRule:'%1001'}, {...values,number:'',caller:'100',called:'200'}]){
    assert.deepEqual(readCdrTemplate('Test',encodeCdrTemplate(v)!)?.values,v)
  }
  for(const extra of [{unmapped:true},{fdateto:'2026-12-01 01:00:00'},{fcallerd_type:null},{flast_minutes:5}])
    assert.equal(readCdrTemplate('Test',JSON.stringify({...JSON.parse(raw),...extra})),null)
  for(const extra of [{durationMin:'60'},{caller:'200'},{sip:'4'},{numberRule:'1234'}])
    assert.equal(encodeCdrTemplate({...values,...extra}),null)
})

test('native templates keep row IDs and preserve unknown fields on rename',()=>{
  const source=[{id:2,name:'Test',personal:'1',raw},{id:3,name:'bad',personal:1,raw:'{'},{id:4,name:'Other',personal:0,raw}]
  const {records,skipped}=visibleTemplates(source,'cdr')
  assert.deepEqual(records,[{id:2,item}])
  assert.equal(skipped,1)
  assert.deepEqual(templateEdit(records,[{...item,name:'Name'}],rights,'cdr'),{id:2,name:'Name',remove:false})
  assert.deepEqual(templateEdit(records,[],rights,'cdr'),{id:2,remove:true})
  assert.equal(visibleTemplates([...source,{...source[0]!,name:'TEST',id:10}],'cdr').records.length,0)
  assert.throws(()=>templateEdit(records,[],{...rights,remove:false},'cdr'),{statusCode:403})
  assert.throws(()=>templateEdit(records,[{...item,name:'<b>test'}],rights,'cdr'),{statusCode:422})
  assert.throws(()=>templateEdit(records,[{...item,name:'Name'},item],rights,'cdr'),{statusCode:403})
})

test('global chart templates expose no filters and cannot replace other users’ charts',()=>{
  const saved=readChartTemplate('Chart',chart)!
  assert.equal(saved.view.metric,'calls')
  assert.deepEqual(readChartTemplate('Chart',encodeChartTemplate(saved)!),saved)
  assert.equal(encodeChartTemplate({...saved,filters:{...saved.filters,number:'1002'}}),null)
  assert.equal(readChartTemplate('Chart',chart.replace('"filters":{}','"filters":{"fcaller":"123"}')),null)
  assert.equal(readChartTemplate('Chart',chart.replace('s_count_all','custom_sql')),null)
  const records=[{item:saved,id:1}]
  assert.throws(()=>templateEdit(records,[],rights,'charts'),{statusCode:403})
  const next=templateListSchema('charts',false).parse([saved,{...saved,name:'New'}])
  assert.equal(templateEdit(records,next,rights,'charts').id,undefined)
})
