import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import {bash,wizard} from './installer-shell.ts'

const password='private $value #1 \\ "more"'
const db=['mysql.example.org','','','system','','',password]
const admin=['admin','administrator-secret','administrator-secret']
const run=(input:string[])=>{
  const result=wizard(input)
  for(const secret of [password,...admin.filter(v=>v.includes('secret'))]) assert.ok(!result.output.includes(secret))
  return result
}
const options={skip:!bash}

test('systemd defaults to all IPv4 interfaces without requiring a host firewall service',()=>{
  const unit=readFileSync('ops/voipmonitor-ce.service','utf8')
  const installer=readFileSync('install.sh','utf8')
  assert.match(unit,/^Environment=NITRO_HOST=0\.0\.0\.0$/m)
  assert.doesNotMatch(unit+'\n'+installer,/\b(?:nft|nftables|iptables|firewalld|ufw)\b/)
})

test('installer defaults to systemd and runs setup in a disposable container only when selected',options,()=>{
  const script=[
    'source ./install.sh',
    'choose_runtime',
    'echo "selected=$deployment"',
    'if [[ $deployment == docker ]]; then',
    '  docker() { printf "%s\\n" "$*"; }',
    '  secrets=/run/voipui-example voipui_gid=123 setup_image=test-image',
    '  as_service node ops/gui-database.ts check --config "$secrets/check.env"',
    'fi',
  ].join('\n')
  const select=(choice:string)=>spawnSync(bash!,['--noprofile','--norc','-c',script],{
    input:choice+'\n',encoding:'utf8',windowsHide:true,
  })
  assert.equal(select('').stdout.trim(),'selected=systemd')
  assert.equal(select('invalid').status,1)
  const container=select('docker')
  assert.equal(container.status,0,container.stderr)
  assert.match(container.stdout,/run --rm -i --network host --read-only --cap-drop ALL/)
  assert.match(container.stdout,/--user 10001:123 .*readonly test-image node ops\/gui-database.ts check/)
})

test('existing GUI checks only, preserves literal secrets and skips sensor setup',options,()=>{
  const result=run(['1',...db,'web.example.org','yes','yes'])
  assert.equal(result.code,0,result.output)
  assert.deepEqual(result.output.match(/DB node ops\/gui-database\.ts \w+/g),['DB node ops/gui-database.ts check'])
  assert.equal(result.config.NUXT_DB_PASSWORD,password)
  assert.equal(result.config.NUXT_DB_CA,undefined)
  assert.equal(result.config.NUXT_DB_ALLOW_PUBLIC_KEY_RETRIEVAL,undefined)
  assert.equal(result.config.NITRO_HOST,'127.0.0.1')
  assert.equal(result.config.NUXT_TRUSTED_PROXY,'127.0.0.1')
  assert.equal(result.config.NUXT_SITE_HOST,'web.example.org')
  assert.equal(result.config.VOIPUI_AUTH_SOURCE,'voipmonitor')
  assert.ok(!result.temporary)
  assert.doesNotMatch(result.output,/Sensor Manager|Manager key|Manager port/)
  assert.deepEqual(result.files,['check.env','database.env'])
})

test('fresh and resume use one database account for migration, checks and the Web UI',options,()=>{
  for(const mode of ['2','3']){
    const result=run([mode,...db,...admin,'','','yes'])
    assert.equal(result.code,0,result.output)
    assert.equal(result.output.match(/Sensor database/g)?.length,1)
    assert.doesNotMatch(result.output,/Type the exact database name/)
    assert.match(result.output,/create the missing GUI tables and first administrator/)
    assert.match(result.output,/--database voipmonitor --admin/)
    assert.equal(result.config.NUXT_DB_NAME,'voipmonitor')
    assert.deepEqual(result.output.match(/DB node ops\/gui-database\.ts \w+/g),['check','install','check'].map(v=>'DB node ops/gui-database.ts '+v))
    assert.equal(result.output.match(/Database password:/g)?.length,1)
    const configs=Array.from(result.output.matchAll(/--config (.+?\/check\.env)/g),m=>m[1])
    assert.equal(configs.length,3)
    assert.equal(new Set(configs).size,1)
    assert.equal(result.output.includes('--resume'),mode==='3')
    assert.ok(!result.temporary)
    assert.equal(result.config.NUXT_DB_USER,'webui')
    assert.equal(result.config.NUXT_DB_PASSWORD,password)
    assert.equal(result.config.NUXT_SITE_HOST,undefined)
    assert.match(result.output,/MySQL 8\.x and MariaDB 10\.11/)
    assert.equal(result.config.NITRO_HOST,'0.0.0.0')
    assert.match(result.output,/0\.0\.0\.0:3100/)
    assert.doesNotMatch(result.output,/Sensor Manager|Manager key|Manager port/)
  }
})

test('Enter selects non-TLS and confirmation persists the RSA retrieval choice without a CA',options,()=>{
  const result=run(['2','127.0.0.1','','calls_test','','yes','','',password,...admin,'','','yes'])
  assert.equal(result.code,0,result.output)
  assert.match(result.output,/127\.0\.0\.1:3306\/calls_test \(TLS=disabled\)/)
  assert.match(result.output,/--database calls_test --admin/)
  assert.equal(result.config.NUXT_DB_NAME,'calls_test')
  assert.match(result.output,/allow MySQL server public key retrieval/)
  assert.equal(result.config.NUXT_DB_TLS,'disabled')
  assert.equal(result.config.NUXT_DB_ALLOW_PUBLIC_KEY_RETRIEVAL,'true')
  assert.equal(result.config.NUXT_DB_CA,undefined)
})

test('direct HTTP can bind to loopback or one interface',options,()=>{
  for(const ip of ['127.0.0.1','192.0.2.10']) {
    const result=run(['1',...db,'',ip,'yes','yes'])
    assert.equal(result.code,0,result.output)
    assert.equal(result.config.NITRO_HOST,ip)
    assert.equal(result.config.NUXT_TRUSTED_PROXY,undefined)
    assert.ok(result.output.includes(ip+':3100'))
  }
})

test('installer stops before database access on unsafe or incomplete input',options,()=>{
  for(const input of [
    ['2',...db,...admin,'','','no'],
    ['3',...db,...admin,'',''],
    ['2',...db,...admin.slice(0,-1),'mismatch'],
    ['1','127.0.0.1','','','','no'],
    ['1','127.0.0.1','','','disabled','no'],
    ['1','127.0.0.1','','','system'],
    ['1','db','70000'],
    ['1',...db,'bad hostname'],
    ['1',...db,'','192.0.2.256','yes','yes'],
    ['1',...db,'','0.0.0.0:80','yes','yes'],
    ['1',...db.slice(0,4),'Invalid/Zone','','pw','','yes','yes'],
  ]) {
    const result=run(input)
    assert.equal(result.code,1,result.output)
    assert.doesNotMatch(result.output,/DB node/)
  }
})
