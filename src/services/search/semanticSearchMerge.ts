import type { SearchResult } from "@/services/db/search";
import type { SearchMatch } from "@/stores/threadStore";
import type { SemanticHit } from "./semanticSearchRuntime";
import type { SearchSort } from "./searchQueryBuilder";

function normalizeExcerpt(text: string | null | undefined): string | null {
  return text?.replace(/\s+/g, " ").trim() || null;
}

/** The mail message a semantic hit points at. */
export function semanticHitMessageId(hit: SemanticHit): string | null {
  const value = hit.metadata?.messageId;
  return typeof value === "string" && value.trim() ? value : null;
}

/** The part of a hit that a list row shows. */
export function hitRow(row: SearchResult): NonNullable<SearchMatch["hit"]> {
  return {
    fromName: row.from_name,
    fromAddress: row.from_address,
    snippet: row.snippet,
    date: row.date,
    sentByMe: row.sent_by_me,
  };
}

/**
 * Group keyword rows and (already filtered) semantic rows into one entry per
 * thread, in display order — the list renders threads in the map's order.
 *
 * By date, both kinds interleave: a semantic match from today belongs above a
 * keyword match from last year. By relevance, keyword matches come first and
 * the semantic ones follow in the order the index ranked them. A thread found
 * both ways keeps its keyword excerpt.
 */
export function combineSearchMatches(
  keywordRows: SearchResult[],
  semanticHits: SemanticHit[],
  semanticRows: SearchResult[],
  sort: SearchSort,
): Map<string, SearchMatch> {
  const passages = new Map<string, { excerpt: string | null; position: number }>();
  semanticHits.forEach((hit, position) => {
    const id = semanticHitMessageId(hit);
    if (!id || passages.has(id)) return;
    passages.set(id, {
      excerpt: normalizeExcerpt(hit.semanticEvidence?.passage ?? hit.snippet),
      position,
    });
  });

  const ranked = [...semanticRows].sort(
    (a, b) =>
      (passages.get(a.message_id)?.position ?? 0) -
      (passages.get(b.message_id)?.position ?? 0),
  );
  const entries = [
    ...keywordRows.map((row) => ({ row, excerpt: normalizeExcerpt(row.match_excerpt) })),
    ...ranked.map((row) => ({ row, excerpt: passages.get(row.message_id)?.excerpt ?? null })),
  ];

  // Keyword entries are visited first, so theirs is the excerpt a thread keeps
  const threads = new Map<string, { match: SearchMatch; date: number }>();
  for (const { row, excerpt } of entries) {
    const existing = threads.get(row.thread_id);
    if (existing) {
      existing.match.messageIds.add(row.message_id);
      if (!existing.match.excerpt) existing.match.excerpt = excerpt;
    } else {
      threads.set(row.thread_id, {
        match: { messageIds: new Set([row.message_id]), excerpt, hit: hitRow(row) },
        date: row.thread_date,
      });
    }
  }

  const ordered = [...threads];
  // Keyword rows alone arrive sorted by the query; the sort is stable
  if (semanticRows.length > 0 && sort !== "relevance") {
    const direction = sort === "oldest" ? 1 : -1;
    ordered.sort(([, a], [, b]) => direction * (a.date - b.date));
  }
  return new Map(ordered.map(([id, { match }]) => [id, match]));
}
