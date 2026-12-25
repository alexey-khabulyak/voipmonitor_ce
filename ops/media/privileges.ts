import { chownSync,lstatSync,readFileSync,readdirSync,realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename,dirname,join } from 'node:path'
import { Invalid } from './capture.ts'

// Never run a media parser as root. The normal systemd unit is already
// voipui. For a root launcher only transfer a newly created private spool
// tree. Its root remains inaccessible to the recipient until the last step.
export function dropMediaPrivileges(folder:string) {
  if(process.getuid?.()!==0) return
  const root=lstatSync(folder)
  let uid=65534,gid=65534
  if(root.uid===0) {
    if(!/^voipui-[a-zA-Z0-9]{6}$/.test(basename(folder)) || dirname(folder)!==realpathSync(tmpdir()) ||
       realpathSync(folder)!==folder || !root.isDirectory() || (root.mode&0o777)!==0o700) throw new Invalid()
    const account=readFileSync('/etc/passwd','utf8').split('\n').find(line=>line.startsWith('voipui:'))?.split(':')
    uid=Number(account?.[2])
    gid=Number(account?.[3])
    if(!Number.isSafeInteger(uid) || uid<=0 || !Number.isSafeInteger(gid) || gid<=0) throw new Invalid()
    const paths:string[]=[]
    function inspect(path:string,depth:number) {
      const stat=lstatSync(path)
      if(stat.uid!==0 || stat.dev!==root.dev || depth>6 || (stat.mode&0o7022)!==0) throw new Invalid()
      if(stat.isDirectory()) {
        for(const entry of readdirSync(path)) inspect(join(path,entry),depth+1)
      } else if(!stat.isFile() || stat.nlink!==1) throw new Invalid()
      paths.push(path)
      if(paths.length>64) throw new Invalid()
    }
    inspect(folder,0)
    for(const path of paths) chownSync(path,uid,gid)
  }
  process.setgroups!([])
  process.setgid!(gid)
  process.setuid!(uid)
  if(process.getuid()!==uid || process.getgid!()!==gid) throw new Invalid()
}
