import assert from 'node:assert/strict'
import test from 'node:test'
import { mysqlTls, mysqlTransport } from '../server/utils/mysql-tls.ts'
import { mysqlOptions, sensorValue } from '../server/utils/db.ts'

test('all connections use the configured sensor database and account', () => {
  const runtime = { dbHost:'localhost', dbPort:3306, dbCa:import.meta.filename, dbName:'voipmonitor',dbUser:'test',dbPassword:'test-password' }
  const globals = globalThis as typeof globalThis & { useRuntimeConfig?: () => typeof runtime }
  const previous = globals.useRuntimeConfig
  globals.useRuntimeConfig = () => runtime
  try {
    for (const name of ['voipmonitor', 'voipmonitor_reference', 'voice-data']) {
      runtime.dbName = name
      const sensor = mysqlOptions()
      assert.equal(sensor.database, name)
      assert.equal(sensor.typeCast, sensorValue)
      assert.equal(sensor.ssl,undefined)
      assert.equal(sensor.allowPublicKeyRetrieval,false)
      assert.equal(sensor.user,runtime.dbUser)
      assert.equal(sensor.password,runtime.dbPassword)
    }
    for (const name of ['','  ',' padded ']) {
      runtime.dbName = name
      assert.throws(() => mysqlOptions(), /Invalid VoIPmonitor database name/)
    }
  } finally {
    if (previous) globals.useRuntimeConfig = previous
    else delete globals.useRuntimeConfig
  }
})


test('MySQL public key retrieval requires both disabled TLS and explicit consent',()=>{
  const host='mysql.example.org', file=import.meta.filename
  for (const flag of [undefined,false,'false','','0','yes','1']) {
    assert.equal(mysqlTransport(host,file,'disabled',flag).allowPublicKeyRetrieval,false)
  }
  for (const flag of [true,'true']) {
    assert.deepEqual(mysqlTransport(host,'missing','disabled',flag),{ssl:undefined,allowPublicKeyRetrieval:true})
    assert.deepEqual(mysqlTransport(host,'missing',undefined,flag),{ssl:undefined,allowPublicKeyRetrieval:true})
    for (const mode of ['verify-ca','verify-identity','system']) {
      const options=mysqlTransport(host,file,mode,flag)
      assert.equal(options.allowPublicKeyRetrieval,false)
      assert.equal(options.ssl?.rejectUnauthorized,true)
    }
    assert.throws(()=>mysqlTransport(host,'missing','verify-ca',flag),/ENOENT/)
  }
})

test('MySQL skips TLS by default and never downgrades explicit TLS on failure',()=>{
  const host='mysql.example.org', file=import.meta.filename
  assert.equal(mysqlTls(host,'missing'),undefined)
  const legacy=mysqlTls('127.0.0.1',file,'verify-ca')!
  assert.ok(legacy.ca?.length)
  assert.equal(legacy.rejectUnauthorized,true)
  const verified=mysqlTls(host,file,'verify-identity')!
  assert.ok(verified.ca?.length)
  assert.equal(verified.verifyIdentity,true)
  assert.deepEqual(mysqlTls(host,'missing','system'),{verifyIdentity:true,rejectUnauthorized:true})
  for(const name of ['127.0.0.1','::1','']) for(const mode of ['verify-identity','system'])
    assert.throws(()=>mysqlTls(name,file,mode),/DNS/)
  for(const mode of ['verify-identity','verify-ca']) assert.throws(()=>mysqlTls(host,'missing',mode),/ENOENT/)
  for(const mode of ['','false','disable','preferred']) assert.throws(()=>mysqlTls(host,file,mode),/NUXT_DB_TLS/)
  assert.equal(mysqlTls('127.0.0.1','missing','disabled'),undefined)
})
