import { z } from 'zod'
import { searchFields, type CdrSearch } from './cdrSearch.ts'
import { validNativeReason } from './nativeAudit.ts'

// Only send conditions with a verified counterpart in RecFilter.Form.
// All-or-nothing so the GUI never reopens a broader partial filter.
const fields=searchFields.pick({
  caller:true,called:true,sourceIp:true,destinationIp:true,sourcePort:true,destinationPort:true,sipCode:true,
}).strict().refine(value=>Object.keys(value).length>0)
export function auditConditions(values:CdrSearch) {
  return Object.keys(values).every(key=>Object.hasOwn(fields.shape,key)) ? values : null
}
export const auditFilterRequest=z.strictObject({
  filters:fields.nullable(),
  reason:z.string().max(512).trim().refine(validNativeReason).optional(),
})

export function nativeFilterData(values:z.infer<typeof fields>|null) {
  if(!values) return null
  const {caller,called,sourceIp,destinationIp,sourcePort,destinationPort,sipCode}=values
  // The original number fields also accept lists, patterns and expressions.
  // Limit literal substring searches to plain telephone numbers.
  if([caller,called].some(number=>number && !/^\+?[0-9]+$/.test(number))) return null
  return JSON.stringify({
    ...(caller || called ? {fcaller:caller,fcalled:called,fcallerd_type:1,fcallerd_search_type:3} : {}),
    ...(sourceIp || destinationIp ? {fsipcallerip:sourceIp,fsipcalledip:destinationIp,fsipcallerdip_type:1} : {}),
    ...(sourcePort || destinationPort ? {fsipcallerport:sourcePort,fsipcalledport:destinationPort,fsipcallerdport_type:1} : {}),
    fsipresponse:sipCode,
  })
}
