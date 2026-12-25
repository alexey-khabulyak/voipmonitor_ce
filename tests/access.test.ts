import test from 'node:test'
import assert from 'node:assert/strict'
import { globSync } from 'node:fs'
import type { Identity } from '../shared/access.ts'
import { apiRights, socketRight, usesDtmf } from '../server/utils/permission-policy.ts'

test('explicit HTTP policies cover all API files and separate media, DTMF, related CDRs and live actions', () => {
  for (const file of globSync('server/api/**/*.ts')) {
    const path = file.replaceAll('\\','/').replace(/^server/,'').replace(/\.(get|put|post)\.ts$/,'')
      .replace(/\/index$/,'').replace('[id]',file.includes('reports') ? '1234-1':'42')
    if (path === '/api/auth' || path === '/api/live.ts') continue
    const method = file.match(/\.(get|put|post)\.ts$/)?.[1]?.toUpperCase() ?? 'GET'
    if(path==='/api/native-billing') {
      assert.equal(apiRights(path,method,{}),null)
      assert.ok(['GET','POST'].includes(method))
      continue
    }
    if(path==='/api/native-ticket-attachment' || path==='/api/calls/42/note-attachment') {
      assert.equal(apiRights(path,method,{}),null)
      assert.equal(method,'GET')
      continue
    }
    if(path==='/api/native-tickets') {
      assert.equal(apiRights(path,method,{}),null)
      assert.ok(['GET','POST'].includes(method))
      continue
    }
    if(path==='/api/native-alerts') {
      assert.equal(apiRights(path,method,{}),null)
      assert.ok(['GET','PUT'].includes(method))
      continue
    }
    if(path==='/api/native-codebooks' || path==='/api/native-directory-csv') {
      assert.equal(apiRights(path,method,{kind:'ip'}),null)
      continue
    }
    if(path==='/api/native-reports' || path==='/api/native-report-access' || path==='/api/native-report-settings' || path==='/api/native-report-archive' || path==='/api/native-report-run' || path==='/api/native-report-preview' || path==='/api/native-report-output' || path==='/api/native-report-schedule' || path==='/api/native-report-copy' || path==='/api/native-report-delete' || path==='/api/native-report-parameters') {
      assert.equal(apiRights(path,method,{view:'sent'}),null)
      assert.equal(apiRights(path,method,{view:'definitions'}),null)
      continue
    }
    const nativeOnly:Record<string,string[]>={
      '/api/calls/42/fax':['calls','details'], '/api/aliases':[], '/api/calls/export':['calls'], '/api/reports':[],
      '/api/storage/alerts':['users','groups'], '/api/storage/reports':['users','groups'],
      '/api/scheduler/alerts':['users','groups'], '/api/scheduler/reports':['users','groups'],
      '/api/native-aliases':['aliases'],
      '/api/native-audit':['audit','users','groups'],
      '/api/native-audit-calls':['audit','users','groups','calls','details'],
      '/api/calls/codebooks':['calls'],
      '/api/calls/filter-audit':['calls'],
      '/api/calls/batch-audit':['calls','details'],
    }
    if(nativeOnly[path]) {
      const admin:Identity={id:'gui:8',name:'admin',nativeActions:{manualReport:true,fax:true} as Identity['nativeActions'],provider:'voipmonitor',pending:false,grants:['users','groups','audit']}
      assert.equal(apiRights(path,method,{}),null)
      assert.deepEqual(apiRights(path,method,{},false,false,admin),nativeOnly[path])
    } else assert.ok(apiRights(path,method,{}),method + ' ' + path)
  }
  assert.equal(apiRights('/api/unlisted','GET',{}),null)
  assert.deepEqual(apiRights('/api/calls/1/audio','GET',{}), ['calls','details','play'])
  assert.deepEqual(apiRights('/api/calls/1/audio','GET',{download:'1'}), ['calls','details','wav'])
  assert.deepEqual(apiRights('/api/messages/file','GET',{format:'pcap'}),['messages','pcap'])
  assert.deepEqual(apiRights('/api/registrations/details','GET',{tab:'calls'}), ['registrations','calls'])
  assert.deepEqual(apiRights('/api/aliases','PUT',{}),null)
  assert.ok(usesDtmf([{},[{dtmfMin:0}]]))
  assert.deepEqual(apiRights('/api/calls/1/dtmf','GET',{}), ['calls','details','dtmf'])
  const reveal = apiRights('/api/calls/1/dtmf-digits','POST',{})!
  assert.deepEqual(reveal, ['calls','details','dtmf','dtmfDigits'])
  assert.equal(socketRight('subscribe cdr.history'),'calls')
  assert.equal(socketRight('subscribe registrations.active'),'registrations')
  assert.equal(socketRight('subscribe calls.active'),'live')
  assert.equal(socketRight('listen 1'),'listen')
  assert.equal(socketRight('sniff {}'),'sniffer')
  assert.equal(socketRight('pcap'),'pcap')
})
