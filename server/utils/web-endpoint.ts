import { defineEventHandler,isError,removeResponseHeader,setResponseHeader,setResponseStatus,type H3Event } from 'h3'

// Keep errors on the HTTP API even for curl's default Accept: */*.
// The HTML error renderer issues a second request without the proxy context.
// Never echo the original URL, submitted credentials or underlying DB error.
export function webEndpoint<T>(handle:(event:H3Event)=>Promise<T>) {
  return defineEventHandler(async event=>{
    try { return await handle(event) }
    catch(error) {
      if(event.node.res.headersSent || event.node.res.destroyed) throw error
      const statusCode=isError(error) && error.statusCode>=400 && error.statusCode<=599 ? error.statusCode : 500
      removeResponseHeader(event,'content-disposition')
      removeResponseHeader(event,'content-length')
      setResponseHeader(event,'content-type','application/json; charset=utf-8')
      setResponseHeader(event,'cache-control','private, no-store')
      setResponseStatus(event,statusCode)
      return {success:false,statusCode,statusMessage:statusCode===401?'Authentication required':
        statusCode===403?'Access denied':'API request failed'}
    }
  })
}
