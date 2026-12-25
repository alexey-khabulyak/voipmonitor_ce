import { configuredCdrPeriod } from '../utils/native-cdr-period'

export default defineEventHandler(event => authResult(async () => {
  const external=authExternal(event)
  const account = await identities.refresh(sessionToken(event),authClient(event),external)
  if (!account) return { identity:null, external:external?.provider, oidc:authOidc(event)?.providers,
    relogin:identities.relogin(sessionToken(event),authClient(event)) }
  // The lists can include group numbers outside a member's own scope.
  const { scopes, stockSensorKey, nativeAuditName, nativeAuditLinks, ...identity } = account
  const cdrPeriod=identity.grants.includes('calls') ? configuredCdrPeriod() : undefined
  return { idleMs:identities.idleMs(sessionToken(event)), identity: { ...identity, cdrPeriod, cdrDeleteEnabled: identity.grants.includes('deleteCdr') && await canDeleteCdr(), restricted: !!scopes?.length } }
}))
