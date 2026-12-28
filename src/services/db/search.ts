import { getDb } from "./connection";
import { parseSearchQuery, type ParsedSearchQuery } from "../search/searchParser";
import { buildSearchQuery, type SearchScope } from "../search/searchQueryBuilder";

export interface SearchResult {
  message_id: string;
  account_id: string;
  thread_id: string;
  subject: string | null;
  from_name: string | null;
  from_address: string | null;
  snippet: string | null;
  match_excerpt: string | null;
  date: number;
  /** Sync's verdict on who sent it; null until it is classified. */
  sent_by_me: number | null;
  /** Newest activity in the thread — what newest/oldest sorting goes by. */
  thread_date: number;
  rank: number;
}

/**
 * Full-text search across messages using FTS5.
 * Supports search operators: from:, to:, subject:, has:attachment, is:unread, etc.
 */
export async function searchMessages(
  query: string,
  accountId?: string,
  limit = 50,
  scope: SearchScope = {},
): Promise<SearchResult[]> {
  const db = await getDb();

  const ftsQuery = query.trim();
  if (!ftsQuery) return [];

  const { sql, params } = buildSearchQuery(parseSearchQuery(ftsQuery), accountId, limit, scope);
  return db.select<SearchResult[]>(sql, params);
}

/**
 * Look the given messages up again under the filters of a search, ignoring its
 * free text. The semantic index knows only what a message says; whether it is
 * unread, from the right person or still in the folder being searched is
 * something only the mail database can answer.
 */
export async function filterMessagesForSearch(
  messageIds: string[],
  parsed: ParsedSearchQuery,
  accountId?: string,
  scope: SearchScope = {},
): Promise<SearchResult[]> {
  if (messageIds.length === 0) return [];
  const db = await getDb();
  const { sql, params } = buildSearchQuery(
    { ...parsed, freeText: "" },
    accountId,
    messageIds.length,
    { ...scope, messageIds },
  );
  return db.select<SearchResult[]>(sql, params);
}
