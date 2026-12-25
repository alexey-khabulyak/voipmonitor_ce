import { sql, type RawBuilder, type SqlBool } from 'kysely'
import { parseRules, type MatchRule } from '../../shared/cdrRules.ts'

type Predicate = RawBuilder<SqlBool>

// Both MySQL (ICU) and MariaDB (PCRE) accept inline case flags. Explicitly
// override the connection collation, particularly for case-sensitive Call-ID.
export function regexMatch(field: RawBuilder<unknown>, pattern: string, sensitive = false): Predicate {
  return sql<SqlBool>`(cast(${field} as char) regexp ${(sensitive ? '(?-i)' : '(?i)') + pattern})`
}

export function matches(field: RawBuilder<unknown>, rule: MatchRule, sensitive = false): Predicate {
  if (rule.regex) return regexMatch(field, rule.value, sensitive)
  const expr = sensitive ? sql`cast(${field} as char) collate utf8mb4_bin` : sql`cast(${field} as char)`
  return sql<SqlBool>`${expr} like ${rule.value} escape '='`
}

// Include at least one match, then reject any excluded value across all sides/events.
export function applyRules(input: string, match: (rule: MatchRule) => Predicate): Predicate {
  return combineRules(parseRules(input)!,match)
}

// Saved groups are already bounded by the codebook column. Parse each member
// independently and combine exclusions once across the entire group.
export function applyGroupRules(entries:readonly string[],match:(rule:MatchRule)=>Predicate) {
  const rules=entries.flatMap(entry=>{
    const parsed=parseRules(entry)
    if(parsed?.length!==1) throw new RangeError('Invalid codebook member')
    return parsed
  })
  if(!rules.length) throw new RangeError('Empty codebook group')
  return combineRules(rules,match)
}

function combineRules(rules:MatchRule[],match:(rule:MatchRule)=>Predicate) {
  const yes = rules.filter(r => !r.exclude).map(match)
  const no = rules.filter(r => r.exclude).map(match)
  const clauses = []
  if (yes.length) clauses.push(sql`(${sql.join(yes, sql` or `)})`)
  if (no.length) clauses.push(sql`not coalesce((${sql.join(no, sql` or `)}), 0)`)
  return sql<SqlBool>`(${sql.join(clauses, sql` and `)})`
}
