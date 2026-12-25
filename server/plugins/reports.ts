import { tickNativeReports } from '../utils/native-report-run'

export default defineNitroPlugin(app => {
  let lastPoll:Awaited<ReturnType<typeof tickNativeReports>>
  let busy=false
  async function check() {
    if (busy) return
    busy=true
    try {
      lastPoll=await tickNativeReports(database(),Date.now(),lastPoll)
    } catch (error) {
      console.error('Report scheduler unavailable', (error as { code?: string }).code)
    } finally { busy=false }
  }
  const timer = setInterval(check, 60000)
  timer.unref()
  app.hooks.hook('close', () => { clearInterval(timer) })
  void check()
})
