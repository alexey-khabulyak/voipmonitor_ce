import { isError } from 'h3'
import { billingQuery } from '../../shared/nativeBilling'
import { nativeBillingPage } from '../utils/native-billing'

export default defineEventHandler(async event=>{
  const parsed=billingQuery.safeParse(getQuery(event))
  if(!parsed.success) throw createError({statusCode:400})
  try {return await nativeBillingPage(database(),event.context.identity,parsed.data)}
  catch(e) {
    if(isError(e)) throw e
    throw createError({statusCode:503,statusMessage:'Billing unavailable'})
  }
})
