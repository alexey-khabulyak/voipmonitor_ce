// Exit codes of ops/media/main.ts and the HTTP status the call card gives each:
// missing file, unsupported capture format, invalid content, too large.
export function workerStatus(code: unknown) {
  return ({ 2: 404, 3: 415, 4: 422, 5: 413 } as Record<string, number | undefined>)[String(code)]
}
