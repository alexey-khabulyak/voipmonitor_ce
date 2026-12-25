import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'

// Loaded lazily with createRequire, so Nitro cannot trace the native binary or font.
const modules='.output/server/node_modules/'
for (const path of ['@napi-rs/canvas','dejavu-fonts-ttf/ttf/DejaVuSans.ttf','dejavu-fonts-ttf/LICENSE',
  'dejavu-fonts-ttf/package.json']) cpSync('node_modules/'+path,modules+path,{recursive:true})

const linux='@napi-rs/canvas-linux-x64-gnu'
if (process.platform==='win32') {
  const local='@napi-rs/canvas-win32-x64-msvc'
  cpSync('node_modules/'+local,modules+local,{recursive:true})
  const pkg=JSON.parse(readFileSync('package-lock.json','utf8')).packages['node_modules/'+linux]
  const archive='.tools/napi-rs-canvas-linux-x64-gnu-'+pkg.version+'.tgz'
  if (existsSync(archive)) {
    const digest=createHash('sha512').update(readFileSync(archive)).digest('base64')
    if ('sha512-'+digest!==pkg.integrity) throw new Error('Linux canvas checksum mismatch')
    mkdirSync(modules+linux,{recursive:true})
    execFileSync('tar.exe',['-xzf',archive,'-C',modules+linux,'--strip-components','1',
      'package/package.json','package/skia.linux-x64-gnu.node'])
  } else console.warn('Windows build only. Build on Linux x64 or supply the matching Linux canvas package for deployment.')
} else cpSync('node_modules/'+linux,modules+linux,{recursive:true})
