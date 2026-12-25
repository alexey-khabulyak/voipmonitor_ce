// The original API also accepts GET with credentials in the address.
// Refuse it explicitly: without this route the request falls through to the
// page shell and a script would save that HTML as its recording.
export default defineEventHandler(event => {
  setResponseHeader(event, 'allow', 'POST')
  setResponseStatus(event, 405)
  return { statusCode: 405, statusMessage: 'Use POST with a request body' }
})
