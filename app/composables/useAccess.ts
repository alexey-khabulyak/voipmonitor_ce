import { canVisit, type Identity, type Permission } from '#shared/access'

export function useAccess() {
  const identity = useState<Identity | null>('identity', () => null)
  const can = (flag: Permission) => identity.value?.grants.includes(flag) ?? false
  const visit = (path: string) => !!identity.value && canVisit(identity.value, path)
  return { identity, can, visit }
}

export async function accountAction(body: Record<string, unknown>) {
  changingIdentity.value = true
  try {
    await $fetch('/api/auth', { method: 'POST', body })
    if (body.action === 'logout' || body.action === 'password' || body.action === 'renew' || body.action === 'otp') location.replace('/')
    else location.reload()
  } catch (error) {
    changingIdentity.value = false
    throw error
  }
}
