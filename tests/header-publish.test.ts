import test from 'node:test'
import assert from 'node:assert/strict'
import { nativeDynamicHeaders } from '../server/utils/dynamic-headers.ts'
test('official GUI header slots require one active, explicitly allowed SIP name and position',()=>{
  const row={type:'dynamic',state:'active',dynamic_table:1,dynamic_column:2,
    header_field:'X-Office',do_not_add_colon:0,special_type:null,delete_at:null}
  const allowed=new Set(['x-office#2','x-token#2'])
  assert.deepEqual(nativeDynamicHeaders([row,{...row,dynamic_table:2}],new Set(['x-office#2.2'])),
    [{name:'X-Office#2.2',active:true,column:'custom_header_2'}])
  const expected=[{name:'X-Office#2',active:true,column:'custom_header_2'}]
  assert.deepEqual(nativeDynamicHeaders([row],allowed),expected)
  assert.deepEqual(nativeDynamicHeaders([{...row,state:null,do_not_add_colon:null}],allowed),expected)
  assert.deepEqual(nativeDynamicHeaders([row,{...row,header_field:'X-Old',state:'delete'}],allowed),[])
  for(const change of [{dynamic_table:2},{dynamic_column:3},{header_field:'X-Token'},
    {header_field:'X-Other'},{state:'delete'},{special_type:'digest_username'},{delete_at:'2026-01-01'},
    {type:'fixed'},{do_not_add_colon:1},{header_field:'X-Office\\nX-Other'}])
    assert.deepEqual(nativeDynamicHeaders([{...row,...change}],allowed),[])
})
