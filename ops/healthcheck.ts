import { get } from 'node:http'

const host = process.env.NUXT_SITE_HOST
const headers = host && process.env.NUXT_TRUSTED_PROXY
  ? {host, 'x-forwarded-proto':'https'} : {}
const bind = process.env.NITRO_HOST
const probe = !bind || bind === '0.0.0.0' ? '127.0.0.1' : bind
const request = get(`http://${probe}:3100/`, {headers, timeout:2500}, response => {
  response.resume()
  process.exit(response.statusCode===200 ? 0 : 1)
})
request.on('timeout', () => request.destroy())
request.on('error', () => process.exit(1))
