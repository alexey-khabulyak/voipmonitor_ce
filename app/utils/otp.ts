// Stock GUI 2026.9.2 issues a 16-character Base32 key and shows it as
// otpauth://totp/VoIPmonitor - <login>?secret=<key>. SHA-1, 30 seconds and six digits are the defaults.
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export function newOtpKey() {
  // 256 is a multiple of 32, so the low five bits are uniform.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => alphabet[byte & 31]).join('')
}
export function otpUri(login: string, key: string) {
  return 'otpauth://totp/' + encodeURIComponent('VoIPmonitor - ' + login) + '?secret=' + key
}
