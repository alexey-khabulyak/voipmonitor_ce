export default defineEventHandler(async () => ({rows: await listNativeGroups(database())}))
