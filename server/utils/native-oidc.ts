import * as client from 'openid-client'
import { readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { z } from 'zod'
import type { ExternalUser } from './native-sso.ts'

const email = z.email().max(254)
const secret = z.string().min(1).max(4096)
const guid = z.guid().refine(value => value === value.toLowerCase())
const settings = z.strictObject({
  google: z.strictObject({
    clientId: z.string().regex(/^[\w-]+\.apps\.googleusercontent\.com$/),
    clientSecret: secret,
  }).optional(),
  microsoft: z.strictObject({
    tenant: guid, clientId: guid, clientSecret: secret,
    // Entra email and preferred_username are mutable. Only the administrator's
    // tenant + object ID binding supplies the address used by Secure users.
    objects: z.record(guid, email).refine(rows => {
      const addresses = Object.values(rows)
      return addresses.length > 0 && new Set(addresses).size === addresses.length
    }),
  }).optional(),
})
type Provider = 'google' | 'microsoft'
type Pending = {
  provider: Provider, ip: string, browser: string, state: string, verifier: string, nonce: string, until: number
}
export const oidcCookie = '__Host-voipui-oidc'
export const oidcLifetime = 300

function configuration(issuer: string, authorize: string, token: string, keys: string,
  config: {clientId: string, clientSecret: string}) {
  const oidc = new client.Configuration({
    issuer, authorization_endpoint: authorize, token_endpoint: token, jwks_uri: keys,
    id_token_signing_alg_values_supported: ['RS256'],
  }, config.clientId, {id_token_signed_response_alg: 'RS256'}, client.ClientSecretPost(config.clientSecret))
  oidc.timeout = 10
  client.enableNonRepudiationChecks(oidc)
  return oidc
}

export function createOidc(host: string, input: unknown) {
  const { google, microsoft } = settings.parse(input)
  const origin = new URL('https://' + host)
  if (origin.host !== host || origin.origin !== 'https://' + host) throw Error('Invalid site host')
  const ms = 'https://login.microsoftonline.com/' + microsoft?.tenant
  const issuers = {
    google: google && configuration('https://accounts.google.com', 'https://accounts.google.com/o/oauth2/v2/auth',
      'https://oauth2.googleapis.com/token', 'https://www.googleapis.com/oauth2/v3/certs', google),
    microsoft: microsoft && configuration(ms + '/v2.0', ms + '/oauth2/v2.0/authorize',
      ms + '/oauth2/v2.0/token', ms + '/discovery/v2.0/keys', microsoft),
  }
  const pending = new Map<string, Pending>()
  const callback = (provider: Provider) => origin.origin + '/auth/' + provider
  async function start(provider: Provider, ip: string, previous?: string) {
    const issuer = issuers[provider]
    if (!issuer || !isIP(ip)) throw Error('Unavailable')
    const now = Date.now()
    for (const [key, item] of pending) {
      if (item.until <= now || item.browser === previous) pending.delete(key)
    }
    if (pending.size >= 512) throw Error('Busy')
    const state = client.randomState(), nonce = client.randomNonce(), browser = client.randomState()
    const verifier = client.randomPKCECodeVerifier()
    const code_challenge = await client.calculatePKCECodeChallenge(verifier)
    const url = client.buildAuthorizationUrl(issuer, {
      response_type: 'code', scope: 'openid profile email', redirect_uri: callback(provider),
      state, nonce, code_challenge, code_challenge_method: 'S256',
    })
    pending.set(state, { provider, ip, browser, state, nonce, verifier, until: now + oidcLifetime * 1000 })
    return { browser, url: url.href }
  }
  async function finish(provider: string, ip: string, browser: string | undefined, path: string): Promise<ExternalUser> {
    const url = new URL(path, origin)
    const state = url.searchParams.get('state')
    const item = state ? pending.get(state) : undefined
    if (!item || item.provider !== provider || item.browser !== browser || item.ip !== ip
        || url.origin + url.pathname !== callback(item.provider)) throw Error('Invalid login')
    pending.delete(item.state)
    if (item.until <= Date.now() || url.searchParams.has('error') || url.searchParams.getAll('state').length !== 1
        || url.searchParams.getAll('code').length !== 1) throw Error('Invalid response')
    const response = await client.authorizationCodeGrant(issuers[item.provider]!, url, {
      expectedState: item.state, expectedNonce: item.nonce, pkceCodeVerifier: item.verifier,
    })
    const claims = response.claims()
    if (!claims || !claims.sub || !Number.isSafeInteger(claims.exp) || claims.exp * 1000 <= Date.now()) {
      throw Error('Invalid ID token')
    }
    const expires = claims.exp * 1000
    if (item.provider === 'google') {
      const subject = email.parse(claims.email)
      if (claims.email_verified !== true || (!subject.endsWith('@gmail.com') &&
          !(typeof claims.hd === 'string' && claims.hd.length))) throw Error('Unverified account')
      return { provider: 'google', subject, expires }
    }
    const subject = microsoft?.objects[guid.parse(claims.oid)]
    if (!subject || claims.tid !== microsoft?.tenant) throw Error('Unknown object')
    return { provider: 'microsoft', subject, expires }
  }
  return { start, finish, providers: (['google','microsoft'] as const).filter(key => issuers[key]) }
}

// Read once per process. Restarting also discards pending codes and all sessions.
let cached: ReturnType<typeof createOidc> | undefined
export function siteOidc(proxy: string, host: string) {
  const file = process.env.VOIPUI_OIDC_FILE
  if (!file || !proxy || !host || process.env.VOIPUI_SSO_FILE) return
  try { return cached ??= createOidc(host, JSON.parse(readFileSync(file, 'utf8'))) }
  catch { return }
}
