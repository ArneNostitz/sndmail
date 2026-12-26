import type { ParsedSearchQuery } from "./searchParser";
import { inTrashSql, notBinnedSql, receivedSql, senderMatchSql } from "@/services/db/trashedMessages";

interface BuiltQuery {
  sql: string;
  params: unknown[];
}

export type SearchSort = "newest" | "oldest" | "relevance";

export interface SearchScope {
  sort?: SearchSort;
  labelIds?: string[];
  excludeSpamTrash?: boolean;
  /**
   * With `from:`, only mail the user received, or only mail they sent. Folders
   * are kept per conversation, so the inbox also holds the user's replies and
   * Sent what they were replying to.
   */
  direction?: "received" | "sent";
  accountIds?: string[];
  savedQuery?: ParsedSearchQuery;
  /** Only consider these messages, e.g. to re-check hits from the semantic index. */
  messageIds?: string[];
  /** Leave out the excerpt around the match, which reads every body found. */
  withoutExcerpt?: boolean;
}

// A thread the user merged into another has no row of its own in any list, so
// a hit inside it belongs to the thread it was merged into. The parts can
// lie in different folders, so a hit is in those of its own thread as well, and
// only its own thread says whether it is in Trash or Spam.
const VISIBLE_THREAD = "COALESCE(own_thread.merged_into, m.thread_id)";

/**
 * Build a parameterized SQL query from a parsed search query.
 * Returns { sql, params } for safe execution.
 */
export function buildSearchQuery(
  parsed: ParsedSearchQuery,
  accountId?: string,
  limit = 50,
  scope: SearchScope = {},
): BuiltQuery {
  const params: unknown[] = [];
  let paramIdx = 1;

  // Read receipts are machine chatter, hidden from every list and thread view
  const whereClauses: string[] = ["m.is_read_receipt = 0"];
  let needsFts = false;

  // Base query - we'll add FTS join conditionally
  let fromClause = "FROM messages m";

  // Free text search via FTS5
  if (parsed.freeText) {
    const terms = (parsed.freeText.match(/"[^"]+"|\S+/g) ?? []).map((term) =>
      term.replace(/^"|"$/g, ""),
    );
    const indexed = terms.filter((term) => [...term].length >= 3);
    if (indexed.length) {
      needsFts = true;
      fromClause =
        "FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid";
      whereClauses.push(`messages_fts MATCH $${paramIdx}`);
      params.push(
        indexed.map((term) => `"${term.replace(/"/g, '""')}"`).join(" AND "),
      );
      paramIdx++;
    }
    // Trigram MATCH cannot find terms shorter than three characters. Only
    // those terms use a literal scan; longer terms still narrow via FTS.
    for (const term of terms.filter((term) => [...term].length < 3)) {
      whereClauses.push(
        `instr(lower(COALESCE(m.subject,'') || ' ' || COALESCE(m.from_name,'') || ' ' || COALESCE(m.from_address,'') || ' ' || COALESCE(m.body_text,'') || ' ' || COALESCE(m.snippet,'')), lower($${paramIdx++})) > 0`,
      );
      params.push(term);
    }
  }

  if (scope.accountIds) {
    whereClauses.push(
      `m.account_id IN (${
        scope.accountIds
          .map((id) => {
            params.push(id);
            return `$${paramIdx++}`;
          })
          .join(",") || "NULL"
      })`,
    );
  }
  if (scope.messageIds) {
    // One JSON parameter: SQLite takes only 32,766 of them
    whereClauses.push(`m.id IN (SELECT value FROM json_each($${paramIdx++}))`);
    params.push(JSON.stringify(scope.messageIds));
  }
  if (scope.labelIds?.length === 1 && scope.labelIds[0] === "TRASH") {
    whereClauses.push(inTrashSql("m"));
  } else if (scope.labelIds?.length) {
    const placeholders = scope.labelIds.map((id) => {
      params.push(id);
      return `$${paramIdx++}`;
    });
    whereClauses.push(
      `EXISTS (SELECT 1 FROM thread_labels scoped WHERE scoped.account_id=m.account_id AND scoped.thread_id IN (m.thread_id, ${VISIBLE_THREAD}) AND scoped.label_id IN (${placeholders.join(",")}))`,
    );
  }
  if (scope.excludeSpamTrash) {
    whereClauses.push(
      `NOT EXISTS (SELECT 1 FROM thread_labels excluded WHERE excluded.account_id=m.account_id AND excluded.thread_id=m.thread_id AND excluded.label_id IN ('SPAM','TRASH'))`,
      notBinnedSql("m"),
    );
  }
  if (scope.savedQuery) {
    const saved = buildSearchQuery(scope.savedQuery, accountId, -1);
    const shifted = saved.sql.replace(
      /\$(\d+)/g,
      (_, index: string) => `$${Number(index) + paramIdx - 1}`,
    );
    whereClauses.push(
      `(m.account_id, m.id) IN (SELECT saved.account_id, saved.message_id FROM (${shifted}) saved)`,
    );
    params.push(...saved.params);
    paramIdx += saved.params.length;
  }

  // Account filter
  if (accountId) {
    whereClauses.push(`m.account_id = $${paramIdx}`);
    params.push(accountId);
    paramIdx++;
  }

  // from: operator
  if (parsed.from) {
    whereClauses.push(
      senderMatchSql("m", parsed.from, `$${paramIdx}`),
    );
    params.push(parsed.from);
    paramIdx++;
    if (scope.direction) whereClauses.push(`${scope.direction === "sent" ? "NOT " : ""}(${receivedSql("m")})`);
  }

  // to: operator
  if (parsed.to) {
    whereClauses.push(`m.to_addresses LIKE '%' || $${paramIdx} || '%'`);
    params.push(parsed.to);
    paramIdx++;
  }

  // subject: operator
  if (parsed.subject) {
    whereClauses.push(`m.subject LIKE '%' || $${paramIdx} || '%'`);
    params.push(parsed.subject);
    paramIdx++;
  }

  // has:attachment
  if (parsed.hasAttachment) {
    whereClauses.push(
      `EXISTS (SELECT 1 FROM attachments a WHERE a.account_id = m.account_id AND a.message_id = m.id)`,
    );
  }

  // is:unread
  if (parsed.isUnread) {
    whereClauses.push(`m.is_read = 0`);
  }

  // is:read
  if (parsed.isRead) {
    whereClauses.push(`m.is_read = 1`);
  }

  // is:starred
  if (parsed.isStarred) {
    whereClauses.push(`m.is_starred = 1`);
  }

  // before: date
  if (parsed.before !== undefined) {
    whereClauses.push(`m.date < $${paramIdx}`);
    params.push(parsed.before);
    paramIdx++;
  }

  // after: date
  if (parsed.after !== undefined) {
    whereClauses.push(`m.date > $${paramIdx}`);
    params.push(parsed.after);
    paramIdx++;
  }

  // label: operator
  if (parsed.label) {
    whereClauses.push(
      `EXISTS (SELECT 1 FROM thread_labels tl JOIN labels l ON l.account_id = tl.account_id AND l.id = tl.label_id WHERE tl.account_id = m.account_id AND tl.thread_id IN (m.thread_id, ${VISIBLE_THREAD}) AND LOWER(l.name) = LOWER($${paramIdx}))`,
    );
    params.push(parsed.label);
    paramIdx++;
  }

  const whereStr =
    whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";
  fromClause +=
    " LEFT JOIN threads own_thread ON own_thread.account_id = m.account_id AND own_thread.id = m.thread_id" +
    ` LEFT JOIN threads search_thread ON search_thread.account_id = m.account_id AND search_thread.id = ${VISIBLE_THREAD}`;
  // A sender search lists that sender's emails, so it goes by their date
  const threadDate = parsed.from ? "m.date" : "COALESCE(search_thread.last_message_at, m.date)";
  const chronologicalOrder = `${threadDate} ${scope.sort === "oldest" ? "ASC" : "DESC"}`;
  const orderBy = `ORDER BY ${scope.sort === "relevance" && needsFts ? "rank ASC, " : ""}${chronologicalOrder}, m.account_id ASC, ${VISIBLE_THREAD} ASC, m.date DESC, m.id ASC`;

  // Return a small body-centered excerpt for the result row. Keeping this in
  // SQL avoids loading complete message bodies into React.
  const excerptTerm = (parsed.freeText.match(/"[^"]+"|\S+/g) ?? [])[0]?.replace(/^"|"$/g, "");
  let matchExcerptSelect = "NULL as match_excerpt";
  if (excerptTerm && !scope.withoutExcerpt) {
    params.push(excerptTerm);
    const placeholder = `$${paramIdx++}`;
    const bodyPosition = `instr(lower(COALESCE(m.body_text,'')), lower(${placeholder}))`;
    const snippetPosition = `instr(lower(COALESCE(m.snippet,'')), lower(${placeholder}))`;
    matchExcerptSelect = `CASE
      WHEN ${bodyPosition} > 0 THEN trim(substr(COALESCE(m.body_text,''), max(1, ${bodyPosition} - 90), 240))
      WHEN ${snippetPosition} > 0 THEN m.snippet
      ELSE NULL
    END as match_excerpt`;
  }

  params.push(limit);

  const sql = `SELECT DISTINCT
    m.id as message_id,
    m.account_id,
    ${VISIBLE_THREAD} as thread_id,
    m.subject,
    m.from_name,
    m.from_address,
    m.snippet,
    ${matchExcerptSelect},
    m.date,
    m.sent_by_me,
    ${threadDate} as thread_date,
    ${needsFts ? "rank" : "0 as rank"}
  ${fromClause}
  ${whereStr}
  ${orderBy}
  LIMIT $${paramIdx}`;

  return { sql, params };
}
