export default defineEventHandler(async event => queryCdrChart(event,await readBody(event)))
