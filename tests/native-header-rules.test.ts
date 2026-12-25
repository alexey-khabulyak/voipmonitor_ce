import test from 'node:test'
import assert from 'node:assert/strict'
import { headerFormula, headerRows, parseHeaders, encodeHeaders } from '../shared/nativeHeaderRules.ts'
import { headerFields, readHeaderRules } from '../server/utils/native-header-rules.ts'

const key='custom_header_1_1'
const row=(pattern:string,level=0)=>({key,pattern,level})
const field={key,id:15,name:'Dept',field:'X-Dept'}
const def={id:15,name:'Dept',header_field:'X-Dept',type:'dynamic',state:'active',special_type:null,
  delete_at:null,dynamic_table:1,dynamic_column:1}
const cols=['cdr_ID','calldate','custom_header_1'].map(col=>({source:'cdr_next_1',col,dataType:'varchar'}))

test('native header assignments require a unique active mapping and readable join keys',()=>{
  assert.deepEqual(headerFields('cdr',[def],cols),[field])
  assert.deepEqual(headerFields('message',[def],cols),[])
  for(const col of cols) assert.deepEqual(headerFields('cdr',[def],cols.filter(v=>v!==col)),[])
  assert.deepEqual(headerFields('cdr',[def,{...def,id:33,state:'delete'}],cols),[])
  assert.deepEqual(headerFields('cdr',[{...def,state:'delete'}],cols),[])
  const fixed={...def,type:'fixed',dynamic_table:null,dynamic_column:null}
  const column={source:'message',col:'custom_header__X-Dept',dataType:'varchar'}
  assert.deepEqual(headerFields('message',[fixed],[column]),[{...field,key:column.col}])
  assert.deepEqual(headerFields('message',[{...fixed,header_field:'invalid.key'}],[column]),[])
})

test('native header rows round-trip colon patterns and nesting, including OR inside AND',()=>{
  const rows=[row('A'),row('B',1),row('C',1),row('D:%_')]
  const raw=encodeHeaders(rows)
  assert.equal(raw.split('\n')[0],'[0,"custom_header_1_1:A"]')
  assert.deepEqual(parseHeaders(raw.replaceAll('\n','\r\n'),[field]),rows)
  assert.equal(headerFormula(rows,r=>r.pattern,(items,op)=>'('+items.join(' '+op+' ')+')'), '((A and (B or C)) or D:%_)')
  assert.equal(encodeHeaders([]),'')
  assert.deepEqual(readHeaderRules({custom_headers_cdr:raw,custom_headers_message:null},{cdr:[field],message:[]}),{cdr:rows,message:[]})
  assert.equal(readHeaderRules({custom_headers_cdr:null,custom_headers_message:raw},{cdr:[field],message:[]}),null)
})

test('unknown, oversized and broken conditions never turn into empty visibility rules',()=>{
  for(const data of [' ', '[]','{}', 'null','[0,"unknown:foo"]','[1,"custom_header_1_1:foo"]',
    '[0,"custom_header_1_1:foo",1]',encodeHeaders([row('a'),row('b',2)]),encodeHeaders(Array(21).fill(row('x'))),
    encodeHeaders([row('x')])+'\ninvalid']) assert.equal(parseHeaders(data,[field]),null)
  for(const pattern of ['','  ','x\n','a\\b','x'.repeat(256)]) assert.ok(!headerRows.safeParse([row(pattern)]).success)
  assert.ok(!headerRows.safeParse([{...row('abc'),key:'custom_header_1_1;'}]).success)
})
