import { readFile } from 'node:fs/promises'
import { Reader, type CityResponse } from 'mmdb-lib'
import type { GeoPlace } from '../../shared/callMap.ts'
import { coordinates } from '../../shared/ipAliases.ts'

let pending: Promise<Reader<CityResponse> | null> | undefined

// One read per process, shared by concurrent requests. Missing data only disables GeoIP.
export function geoReader() {
  const file = useRuntimeConfig().geoipFile
  if (!file) return Promise.resolve(null)
  return pending ??= readFile(file).then(buffer => new Reader<CityResponse>(buffer)).catch(error => {
    console.error('Local GeoIP unavailable', error.code ?? 'MMDB')
    return null
  })
}

export function geoPlace(db: Reader<CityResponse> | null, ip: string): GeoPlace | undefined {
  try {
    const result = db?.get(ip)
    if (!result?.location) return
    const { latitude, longitude } = result.location
    if ((!latitude && !longitude) || !coordinates.safeParse({ latitude, longitude }).success) return
    const name = (lang: 'en' | 'ru') => [result.city?.names?.[lang] || result.city?.names?.en,
      result.country?.names?.[lang] || result.country?.names?.en || result.country?.iso_code].filter(Boolean).join(', ')
    return { latitude, longitude, en: name('en'), ru: name('ru') }
  } catch { return }
}
