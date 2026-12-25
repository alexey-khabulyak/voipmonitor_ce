export default defineEventHandler(event => nativeCapture(database(),event.context.identity))
