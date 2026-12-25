import { nativeDirectory } from '../utils/native-access'

export default defineEventHandler(async event=>{
  const { directory } = await nativeDirectory(database(),event.context.identity,authClient(event))
  return directory
})
