export default defineEventHandler(async event => {
  const catalog = getQuery(event).catalog === '1'
  setResponseHeader(event,'Cache-Control','private, no-store')
  const headers = await headerCatalog(database(),useRuntimeConfig(event).cdrHeaders,
    catalog ? process.env.VOIPUI_DYNAMIC_HEADERS : '')
  if (!catalog) return headers.map(({ name }) => name)
  return headers.map(({column,...option}) => option)
})
