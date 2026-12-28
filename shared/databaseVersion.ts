// MariaDB may prefix the server version with the MySQL compatibility version.
// Keep build labels, distributions and other server details out of diagnostics.
export type DatabaseEngine = 'MariaDB' | 'MySQL'

export function databaseVersion(raw:string):{engine:DatabaseEngine,version:string}|null {
  const maria=/mariadb/i.test(raw)
  const match=maria
    ? /^(?:5\.5\.5-)?(\d{1,3}\.\d{1,3}\.\d{1,6})-MariaDB\b/i.exec(raw)
    : /^(\d{1,3}\.\d{1,3}\.\d{1,6})\b/.exec(raw)
  if (!match) return null
  return {engine:maria?'MariaDB':'MySQL',version:match[1]!}
}
