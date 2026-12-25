import type { Identity } from '../../shared/access.ts'
import type { Visibility } from '../../shared/visibility.ts'

export type ServerIdentity = Identity & { stockSensorKey?:true, scopes?: Visibility[], nativeAuditName?:string, nativeAuditLinks?:{single:boolean,batch:boolean,filter?:boolean} }

// External APIs and shared links cannot apply a viewer's visibility rules.
export function unrestrictedAccount(actor: ServerIdentity) {
  return !actor.restricted && !actor.scopes?.length && !actor.numberMask
}
