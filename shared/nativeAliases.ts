import { z } from 'zod'
import { aliasLimit, aliasNetwork, aliasSchema } from './ipAliases.ts'

const key = z.int().positive().max(2147483647)
const revision = z.string().regex(/^[a-f0-9]{64}$/)
export const nativeAliasFields = z.strictObject({
  name: aliasSchema.shape.name,
  ip: z.ipv4(),
  mask: z.int().min(0).max(32).nullable(),
  port: aliasSchema.shape.port,
  color: aliasSchema.shape.color.or(z.literal('')),
  sensors: z.array(key).max(aliasLimit).refine(ids => new Set(ids).size === ids.length),
})
export const nativeAliasChange = z.discriminatedUnion('action', [
  z.strictObject({ action:z.literal('create'), revision, data:nativeAliasFields }),
  z.strictObject({ action:z.literal('edit'), revision, id:key, data:nativeAliasFields }),
  z.strictObject({ action:z.literal('delete'), revision, id:key }),
])
export type NativeAliasChange = z.infer<typeof nativeAliasChange>
export type NativeAliasFields = z.infer<typeof nativeAliasFields>
export type NativeAliasRow = NativeAliasFields & {id:number, supported:boolean}
export type NativeAliases = {
  revision:string
  rows:NativeAliasRow[]
  sensors:{id:number, number:number, name:string|null}[]
  rights:Record<NativeAliasChange['action'],boolean>
  latin1:boolean
}

export function aliasNameFits(name:string, latin1:boolean) {
  return !/[\uD800-\uDFFF]/.test(name) && (!latin1 || !/[^\u0000-\u00ff]/.test(name))
}

export function aliasConflict(a:NativeAliasFields, b:NativeAliasFields) {
  const prefix = a.mask||32
  return prefix===(b.mask||32) && aliasNetwork(a.ip,prefix)===aliasNetwork(b.ip,prefix) && a.port===b.port &&
    ((!a.sensors.length && !b.sensors.length) || a.sensors.some(id=>b.sensors.includes(id)))
}
