// Apply before CSV quoting, only to text. A spreadsheet can ignore leading
// whitespace and control characters when deciding whether a cell is a formula.
export function csvText(input:string) {
  const text=input.replaceAll('\0','')
  return /^[\s\p{Cc}\p{Cf}]*[=+@\-＝＋＠－]/u.test(text) ? "'"+text : text
}
