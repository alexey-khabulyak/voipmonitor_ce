import { allowedRequest } from '../utils/ingress'
import { readLeg, recordKey } from '../utils/call-key'

export default defineEventHandler(async event => {
  const peer = event.node.req.socket.remoteAddress || ''
  const allowed = allowedRequest(useRuntimeConfig(event), peer, name => getRequestHeader(event, name))
  if (!allowed || (event.path.startsWith('/api/') && foreignFetch(getRequestHeader(event, 'sec-fetch-site')))) {
    throw createError({ statusCode: 403 })
  }
  const path = event.path.split('?')[0]!
  if (!/^\/api\//i.test(path)) {
    if (path.includes('\\') || path.includes('//') || path.includes('%') || path.includes('/.'))
      throw createError({ statusCode: 400 })
    return
  }
  setResponseHeaders(event, {
    'cache-control': 'private, no-store',
    'cross-origin-resource-policy': 'same-origin',
    'x-content-type-options': 'nosniff'
  })
  beginAudit(event, path)
  await authorizeApi(event, path)
  const scopes = event.context.identity?.scopes
  if (scopes?.length) {
    // All per-call handlers (including files and notes) use the same composite key.
    const id = /^\/api\/calls\/(\d+)\//.exec(path)?.[1]
    if (id) {
      const key = recordKey.safeParse({ ID: id, calldate: getQuery(event).date })
      if (!key.success) throw createError({ statusCode: 400, statusMessage: 'Invalid call key' })
      try {
        await readLeg(key.data.ID, key.data.calldate, scopes)
      } catch (error) {
        if ((error as { statusCode?: number }).statusCode === 404) markAudit(event, { outsideScope: true })
        throw error
      }
    }
  }
})
