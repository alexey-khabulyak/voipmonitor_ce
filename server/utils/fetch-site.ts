// The WebUI calls its own API from its own origin only. A sibling host of the
// same site still carries the SameSite cookie, so it is refused as well.
// Clients that send no Fetch Metadata (scripts, older browsers) pass through.
export function foreignFetch(site: string | null | undefined) {
  return !!site && site !== 'same-origin' && site !== 'none'
}
