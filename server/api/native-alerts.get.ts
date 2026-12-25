import { nativeAlertPage } from '../utils/native-alerts'

export default defineEventHandler(async event=>{
  try { return await nativeAlertPage(database(),event.context.identity) }
  catch { throw createError({statusCode:503,statusMessage:'Alerts unavailable'}) }
})
