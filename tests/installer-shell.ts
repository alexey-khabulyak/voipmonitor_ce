import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseEnv } from 'node:util'

// Use Git Bash on Windows, never the WSL launcher. Run only the prompts,
// credential rendering and database workflow, with no host-level privileges.
const gitBash=join(process.env.ProgramFiles || 'C:\\Program Files','Git','bin','bash.exe')
export const bash=process.platform==='win32' ? (existsSync(gitBash)?gitBash:undefined) : '/bin/bash'

export function wizard(input:string[],realDatabase=false) {
  if(!bash) throw Error('Bash required')
  const dir=mkdtempSync(join(tmpdir(),'voipui-wizard-')).replaceAll('\\','/')
  try {
    const script=[
      'source ./install.sh',
      'secrets="$1"; cfg=/etc/voipmonitor-ce; deployment=systemd',
      'chgrp() { :; }',
      realDatabase ? 'as_service() { "$@"; }' :
        'as_service() { if [[ $2 == ops/gui-database.ts ]]; then printf "DB %s\\n" "$*" >&2; else "$@"; fi; }',
      'questions','confirm_installation','stage_settings','run_database',
    ].join('\n')
    const result=spawnSync(bash,['--noprofile','--norc','-c',script,'test',dir],{
      input:input.join('\n')+'\n',encoding:'utf8',timeout:60000,windowsHide:true,
      env:{...process.env,MSYS2_ARG_CONV_EXCL:'*'},
    })
    if(result.error) throw result.error
    const read=(name:string)=>existsSync(join(dir,name))?readFileSync(join(dir,name),'utf8'):''
    return {code:result.status, output:result.stdout+result.stderr, config:parseEnv(read('database.env')),
      files:readdirSync(dir).sort(), temporary:!!read('admin-password')}
  } finally { rmSync(dir,{recursive:true,force:true}) }
}
