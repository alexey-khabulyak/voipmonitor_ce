export const preferenceKeys = ['language','timeZone','cdrColumns','liveColumns','csvSeparator','confirmClose'] as const
export type PreferenceKey = typeof preferenceKeys[number]
export type Preference = { revision:number, value:string|null, readOnly?:boolean }
export type Preferences = {
  account:string
  masked:boolean
  settings:Partial<Record<PreferenceKey,Preference>>
}
