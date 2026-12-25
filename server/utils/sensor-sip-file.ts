import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { maxSipBytes } from './sip-flow'

import type { Endpoint } from './manager'

export async function sensorSipFile(endpoint:Endpoint, file:{date:string,stem:string}, kind:'REG'|'SIP'|'SS7',
  folder:string, signal:AbortSignal) {
  // Reuse the isolated SIP decompressor with a fixed local filename.
  endpoint=await mediaEndpoint(endpoint)
  const path = join(folder, spoolPath(file.date, 'media', 'SIP'))
  await mkdir(dirname(path), { recursive:true })
  const found = await fetchSpool(endpoint, file.date, file.stem, kind, path, signal, maxSipBytes)
  if (!found) throw createError({ statusCode:410, statusMessage:'SIP capture missing' })
  const { stdout } = await promisify(execFile)(process.execPath,
    ['ops/media/main.ts', folder, file.date, 'sip', endpoint.host],
    { encoding:'buffer', maxBuffer:maxSipBytes, signal, env:{ PATH:'/usr/bin:/bin' } }
  ).catch(error => {
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw createError({ statusCode:413 })
    const status = workerStatus(error.code)
    if (status) throw createError({ statusCode:status })
    throw error
  })
  return stdout
}
