import { codebookQuery } from '../../shared/nativeCodebooks'
import { nativeCodebooks } from '../utils/native-codebooks'

export default defineEventHandler(event=>{
  const query=codebookQuery.safeParse(getQuery(event))
  if (!query.success) throw createError({statusCode:400})
  return nativeCodebooks(database(),event.context.identity,query.data.kind)
})
