import { nativeHistorySize } from '../../utils/native-monitor'
export default defineEventHandler(async event => {
  try {
    return await nativeHistorySize(database(),'alerts')
  } catch {
    throw createError({ statusCode: 503, statusMessage: 'History storage unavailable' })
  }
})
