import assert from 'node:assert/strict'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { parseEnv } from 'node:util'
import test from 'node:test'
import { flags, permissionSections } from '../shared/access.ts'

const readme=readFileSync('README.md','utf8')

test('the built preview defaults to all IPv4 interfaces and accepts a configured host',()=>{
  const env=parseEnv(readFileSync('.env.example','utf8'))
  assert.equal(env.VOIPUI_AUTH_SOURCE,'voipmonitor')
  assert.equal(env.NUXT_DB_PORT,'3306')
  assert.equal(env.NUXT_DB_TLS,'disabled')
  assert.equal(env.NUXT_DB_CA,undefined)
  assert.ok(!env.NUXT_TRUSTED_PROXY)
  const config=readFileSync('nuxt.config.ts','utf8')
  assert.match(config,/trustedProxy:\s*''/)
  const preview=readFileSync('ops/start-local.mjs','utf8')
  assert.equal(env.NITRO_HOST,'0.0.0.0')
  assert.match(preview,/NITRO_HOST\s*\|\|=\s*'0\.0\.0\.0'/)
  assert.doesNotMatch(preview,/child_process|\bssh\b/)
})

test('deployment files configure only the Web UI and its reverse proxy',()=>{
  const files=readdirSync('ops',{recursive:true,encoding:'utf8'}).map(name=>name.replaceAll('\\','/'))
  assert.deepEqual(files.filter(name=>/\.(?:conf|cfg|service|timer|nft|example|sh)$/.test(name)).sort(),
    ['nginx/voipmonitor.conf','voipmonitor-ce.service'])
})

test('each supported permission is present exactly once in the editor',()=>{
  const supported=[
    'alerts','aliases','audit','billing','calls','capture','charts','dashboard','deleteCdr','details',
    'directories','directoryEdit','dtmf','dtmfDigits','export','groups','headerPublish','listen','live',
    'messages','network','pcap','play','purgeAlerts','registrations','reports','sensors','share','sip',
    'sniffer','spectrogram','ss7','summary','system','tickets','users','wav','webApi','writeNotes',
  ]
  assert.deepEqual(Object.values(permissionSections).flatMap(Object.keys).sort(),supported)
  assert.deepEqual([...flags].sort(),supported)
})

test('the public installation guide only links to files in the release',()=>{
  for(const [,path] of readme.matchAll(/\]\((?!https?:|#)([^)#]+)(?:#[^)]*)?\)/g)) {
    assert.ok(existsSync(path!),path)
    assert.doesNotMatch(path!,/\.md$/i)
  }
})

test('a fresh installation explicitly provisions the GUI and checks runtime access',()=>{
  const fresh=readme.split('## Fresh installation')[1]?.split('\n## ')[0] ?? ''
  assert.match(fresh,/npm run db:install -- --config[\s\S]+--database[\s\S]+--admin[\s\S]+--password-file/)
  assert.match(fresh,/npm run db:check -- --config/)
})

test('the legacy cutover uses the existing database and never runs the installer',()=>{
  const cutover=readme.split('## Replace the legacy Web UI')[1]?.split('\n## ')[0] ?? ''
  assert.match(cutover,/npm run db:check -- --config/)
  assert.doesNotMatch(cutover,/npm run db:install/)
  assert.match(cutover,/rollback/i)
})

test('only the VoIPmonitor identity source starts and anonymous clients have no profile',()=>{
  const script=`import {identities} from './server/utils/identities.ts'
    if(identities.identify('')!==null) throw Error('Unexpected identity')`
  for(const source of [undefined,'voipmonitor','invalid']){
    const env={...process.env}
    if(source===undefined) delete env.VOIPUI_AUTH_SOURCE
    else env.VOIPUI_AUTH_SOURCE=source
    const result=spawnSync(process.execPath,['--input-type=module','-e',script],{
      env,encoding:'utf8',windowsHide:true,timeout:15000
    })
    if(source==='invalid'){
      assert.notEqual(result.status,0)
      assert.match(result.stderr,/VOIPUI_AUTH_SOURCE must be voipmonitor/)
    } else assert.equal(result.status,0,result.stderr)
  }
})
