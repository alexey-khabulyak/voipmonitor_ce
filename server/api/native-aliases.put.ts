import { nativeAliasChange } from '../../shared/nativeAliases'
import { nativeAliasDirectory } from '../utils/native-aliases'

export default defineEventHandler(async event => {
  if (Number(getRequestHeader(event,'content-length'))>32768) throw createError({statusCode:413})
  const change = nativeAliasChange.safeParse(await readBody(event))
  if (!change.success) throw createError({statusCode:400,statusMessage:'Invalid IP Lookup entry'})
  return nativeAliasDirectory(database(),event.context.identity,change.data)
})
