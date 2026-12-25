import { buildAliasLookup } from '#shared/ipAliases'

const aliasKey: InjectionKey<ComputedRef<ReturnType<typeof buildAliasLookup>>> = Symbol('ip-aliases')

export function provideIpAliases() {
  const { data, refresh, status } = useFetch('/api/aliases', { retry: 0, lazy: true })
  provide(aliasKey, computed(() => buildAliasLookup(data.value?.rows ?? [])))
  return { data, refresh, status }
}

export function provideCdrAliases() {
  // Native labels travel with visible records. Never substitute a local alias from another sensor.
  provide(aliasKey,computed(() => buildAliasLookup([])))
}

export function useIpAliases() {
  return inject(aliasKey)!
}
