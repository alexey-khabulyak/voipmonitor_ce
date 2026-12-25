import { nativeAliasDirectory } from '../utils/native-aliases'

export default defineEventHandler(event => nativeAliasDirectory(database(), event.context.identity))
