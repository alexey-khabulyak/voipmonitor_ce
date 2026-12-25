import { nativeJobs } from '../../utils/native-monitor'

export default defineEventHandler(async event => {
  try {
    return await nativeJobs(database(),'reports')
  } catch {
    throw createError({ statusCode: 503, statusMessage: 'Schedule unavailable' })
  }
})
