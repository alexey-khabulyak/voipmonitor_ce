import { directoryCsvQuery, directoryCsvSelection, directoryTable } from '../../shared/nativeDirectoryCsv'
import { nativeDirectoryCsv } from '../utils/native-directory-csv'

export default defineEventHandler(async event=>{
  if (Number(getRequestHeader(event,'content-length'))>32768) throw createError({statusCode:413})
  const query=directoryCsvQuery.safeParse(getQuery(event))
  const selection=directoryCsvSelection.safeParse(await readBody(event))
  if (!query.success || !selection.success) throw createError({statusCode:400})
  const {kind}=query.data
  const content=await nativeDirectoryCsv(database(),event.context.identity,kind,selection.data.ids)
  setResponseHeaders(event,{
    'content-type':'text/csv; charset=utf-8',
    'content-disposition':'attachment; filename="'+directoryTable(kind)+'.csv"',
  })
  return content
})
