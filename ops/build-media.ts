import './build-reports.ts'
import { cpSync, writeFileSync } from 'node:fs'

// Node 24 runs these TypeScript files directly, outside the Nitro bundle.
// Include the Linux x64 prebuild even when packaging on a Windows workstation.
cpSync('ops/media','.output/ops/media',{ recursive:true, filter:path => !path.endsWith('.json') })
cpSync('shared/callDate.ts','.output/shared/callDate.ts')
cpSync('shared/ipRanges.ts','.output/shared/ipRanges.ts')
cpSync('shared/sipFrame.ts','.output/shared/sipFrame.ts')
// The standalone ESNext module contains the encoder and its WASM payload.
for (const file of ['package.json','LICENSE','dist/esnext/index.mjs']) {
  cpSync('node_modules/wasm-media-encoders/'+file,'.output/ops/node_modules/wasm-media-encoders/'+file)
}
writeFileSync('.output/ops/package.json',JSON.stringify({ type:'module' }))
for (const file of ['index.js','package.json','LICENSE.txt','build/koffi/linux_x64/koffi.node']) {
  cpSync('node_modules/koffi/'+file,'.output/ops/node_modules/koffi/'+file)
}
