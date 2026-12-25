// MySQL DATETIME[(fsp)] as returned by mysql2 with dateStrings enabled.
// Validate the calendar separately; JS Date would discard sub-millisecond digits.
export function validCallDate(value: string) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,6})?$/.test(value)) return false
  const whole = value.slice(0, 19).replace(' ', 'T')
  const instant = new Date(whole + 'Z')
  return Number.isFinite(+instant) && instant.toISOString().slice(0, 19) === whole
}
