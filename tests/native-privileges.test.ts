import test from 'node:test'
import assert from 'node:assert/strict'
import { Kysely, DummyDriver, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler } from 'kysely'
import { deletePrivilege } from '../server/utils/native-privileges.ts'

test('native DELETE checks the current MySQL account at table, database and global scope',()=>{
  const db=new Kysely<object>({dialect:{
    createAdapter:()=>new MysqlAdapter(),createDriver:()=>new DummyDriver(),
    createIntrospector:d=>new MysqlIntrospector(d),createQueryCompiler:()=>new MysqlQueryCompiler(),
  }})
  for(const name of [undefined,'users','sensors','custom_config','cdr_note']) {
    const {sql,parameters}=deletePrivilege(name).compile(db)
    const parts=sql.split('union all')
    assert.equal(parts.length,3)
    for(const part of parts) {
      assert.match(part,/privilege_type='DELETE' and grantee=concat/)
      assert.match(part,/current_user\(\)/)
    }
    assert.match(parts[0]!,/table_privileges where table_schema=database\(\)/)
    assert.match(parts[0]!,name ? /table_name=\?/ : /table_name=c\.table_name/)
    assert.deepEqual(parameters,name?[name]:[])
    assert.match(parts[1]!,/schema_privileges where table_schema=database\(\)/)
    assert.match(parts[2]!,/user_privileges/)
  }
})
