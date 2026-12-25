import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { sensor, gui } from './stock-schema.ts'
import { migrationPlan } from '../ops/gui-database.ts'
import test from 'node:test'
import assert from 'node:assert/strict'

test('the only deployment SQL is the explicit GUI migration',()=>{
  const scripts=readdirSync('ops',{recursive:true,encoding:'utf8'})
    .filter(name=>name.endsWith('.sql')).map(name=>name.replaceAll('\\','/'))
  assert.deepEqual(scripts,['migrations/001-gui.sql'])
})

test('the WebUI backend changes no sensor schema except its reserved Live Sniffer tables',()=>{
  const ddl=/\b(?:alter|create|drop|rename|truncate)\s+(?:unique\s+)?(?:table|index|event|trigger|database|schema|view|procedure|function)\b/i
  for (const file of readdirSync('server',{recursive:true,encoding:'utf8'})) {
    if (!file.endsWith('.ts')) continue
    const code = readFileSync(join('server',file),'utf8')
    assert.doesNotMatch(code,/\.schema\.(?:create|drop|alter)/,file)
    // Owner's exception of 24.12.2026. Like the original GUI, a capture creates and clears livepacket_<UID>.
    if (file.replaceAll('\\','/') === 'utils/sniffer-slots.ts') {
      assert.match(code,/^const tableName = \(uid:number\) => 'livepacket_'\+uid$/m)
      const target='${sql.table(tableName(uid))}'
      assert.deepEqual(code.match(new RegExp(ddl.source+'[^\\n]*','gi'))?.map(s=>s.slice(0,s.indexOf(target)+target.length)),
        ['create table if not exists '+target,'truncate table '+target])
      continue
    }
    assert.doesNotMatch(code,ddl,file)
  }
})


test('manual installation creates only the 143 stock GUI tables in dependency order',()=>{
  assert.equal(sensor.size,47)
  assert.equal(gui.size,143)
  const created=new Set<string>()
  let bindings=0
  for(const {name,statement} of migrationPlan()) {
    assert.ok(gui.has(name) && !sensor.has(name),name)
    assert.doesNotMatch(statement,/\b(?:alter|drop|truncate|rename|insert|select|grant|definer|trigger|like|as\s+select)\b|\/\*|AUTO_INCREMENT\s*=/i,name)
    assert.match(statement,/\) ENGINE=InnoDB /,name)
    for(const [,table,field] of statement.matchAll(/REFERENCES `(\w+)` \(`(\w+)`\)/g)) {
      assert.ok(sensor.has(table!) || created.has(table!) || table===name,name+' references '+table)
      if(table==='sensors') {
        bindings++
        assert.equal(field,'id_sensor')
        assert.match(statement,/`(?:sensor_id|id_sensor)` int unsigned/)
      }
    }
    created.add(name)
  }
  assert.equal(bindings,10)
  assert.deepEqual(created,gui)
  assert.deepEqual(readdirSync('ops/migrations').filter(f=>f.endsWith('.sql')),['001-gui.sql'])
})
