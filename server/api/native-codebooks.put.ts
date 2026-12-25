import { codebookQuery, codebookChange, codebookDelete } from '../../shared/nativeCodebooks'
import { directoryImport, csvFileLimit } from '../../shared/nativeDirectoryImport'
import { nativeCodebooks } from '../utils/native-codebooks'

export default defineEventHandler(async event=>{
  if (Number(getRequestHeader(event,'content-length'))>2*csvFileLimit+1024) throw createError({statusCode:413})
  const query=codebookQuery.safeParse(getQuery(event))
  const change=codebookChange.or(directoryImport).or(codebookDelete).safeParse(await readBody(event))
  if (!query.success || !change.success) throw createError({statusCode:400})
  return nativeCodebooks(database(),event.context.identity,query.data.kind,change.data)
})
