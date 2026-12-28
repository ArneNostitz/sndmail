import { filterMessagesForSearch, searchMessages, type SearchResult } from "@/services/db/search";
import { getMessageBodies } from "@/services/db/messages";
import { parseSearchQuery } from "@/services/search/searchParser";
import type { SearchScope } from "@/services/search/searchQueryBuilder";
import { semanticHitMessageId } from "@/services/search/semanticSearchMerge";
import { isSemanticSearchReady, semanticSearch } from "@/services/search/semanticSearchRuntime";
import { askInbox as callAskInbox } from "./aiService";
import { promptBody, promptDate, promptSender } from "./threadPrompt";

/** Messages handed to the model, and shown as sources. */
const MAX_SOURCES = 10;
const EXCERPT_LENGTH = 1200;
const MAX_TERMS = 8;
const PER_TERM = 40;

const STOP_WORDS = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "being",
  "have", "has", "had", "do", "does", "did", "will", "would", "could",
  "should", "may", "might", "shall", "can", "need", "dare", "ought",
  "used", "to", "of", "in", "for", "on", "with", "at", "by", "from",
  "as", "into", "through", "during", "before", "after", "above", "below",
  "between", "out", "off", "over", "under", "again", "further", "then",
  "once", "here", "there", "when", "where", "why", "how", "what", "which",
  "who", "whom", "this", "that", "these", "those", "am", "about", "up",
  "my", "me", "i", "we", "our", "you", "your", "he", "she", "it", "they",
  "them", "his", "her", "its", "and", "but", "or", "nor", "not", "so",
  "very", "just", "also", "any", "each", "every", "all", "both", "few",
  "more", "most", "some", "such", "no", "only", "own", "same", "than",
  "too", "if", "tell", "know", "find", "get", "got", "email", "emails",
  "mail", "mails", "message", "messages", "show", "give",
]);

/** The words of a question worth searching for, each once. */
export function extractSearchTerms(question: string): string[] {
  const terms = question
    .split(/\s+/)
    .map((word) =>
      word
        .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
        .replace(/['’]s$/i, ""),
    )
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word.toLowerCase()));
  return [...new Map(terms.map((term) => [term.toLowerCase(), term])).values()];
}

const keyOf = (row: SearchResult) => `${row.account_id}\u0000${row.message_id}`;

/**
 * The messages most likely to hold the answer.
 *
 * A question is not a search query: hardly any mail contains every word of
 * "when did Ada say the plumber was coming". Each word is searched on its own
 * and a message scores for the ones it has, rare words counting for more; the
 * semantic index adds the mails that say it in other words.
 */
async function findRelevantMessages(
  question: string,
  terms: string[],
  accountIds: string[],
): Promise<SearchResult[]> {
  const scope: SearchScope = { accountIds, excludeSpamTrash: true, sort: "relevance" };
  const found = new Map<string, { row: SearchResult; score: number }>();
  const add = (row: SearchResult, score: number) => {
    const entry = found.get(keyOf(row));
    if (entry) entry.score += score;
    else found.set(keyOf(row), { row, score });
  };

  // Words under three letters cannot use the index; alone they are all there is
  const indexed = terms.filter((term) => [...term].length >= 3);
  const searched = (indexed.length > 0 ? indexed : terms).slice(0, MAX_TERMS);
  const perTerm = await Promise.all(
    searched.map((term) => searchMessages(term, undefined, PER_TERM, scope)),
  );
  for (const rows of perTerm) {
    for (const row of rows) add(row, 1 / Math.sqrt(rows.length));
  }

  if (isSemanticSearchReady()) {
    try {
      const { hits } = await semanticSearch(question, PER_TERM);
      const ids = [
        ...new Set(hits.map(semanticHitMessageId).filter((id): id is string => id !== null)),
      ];
      // The index knows nothing of folders or accounts; the mail database does
      const rows = await filterMessagesForSearch(ids, parseSearchQuery(""), undefined, scope);
      for (const row of rows) add(row, 1 / (1 + ids.indexOf(row.message_id) / 5));
    } catch (err) {
      console.warn("Semantic search failed, answering from keyword matches:", err);
    }
  }

  return [...found.values()]
    .sort((a, b) => b.score - a.score || b.row.date - a.row.date)
    .slice(0, MAX_SOURCES)
    .map(({ row }) => row);
}

/** The part of a long mail around the first of the words asked about. */
function excerpt(body: string, terms: string[]): string {
  if (body.length <= EXCERPT_LENGTH) return body;
  const lower = body.toLowerCase();
  const positions = terms
    .map((term) => lower.indexOf(term.toLowerCase()))
    .filter((position) => position >= 0);
  const first = positions.length > 0 ? Math.min(...positions) : 0;
  const start = Math.max(0, Math.min(first - 200, body.length - EXCERPT_LENGTH));
  const end = start + EXCERPT_LENGTH;
  return `${start > 0 ? "…" : ""}${body.slice(start, end)}${end < body.length ? "…" : ""}`;
}

export interface AskInboxResult {
  answer: string;
  /** In the order the answer numbers them: `[1]` is the first. */
  sourceMessages: SearchResult[];
}

/**
 * Answer a natural language question from the mail in the given mailboxes.
 */
export async function askMyInbox(
  question: string,
  accountIds: string[],
): Promise<AskInboxResult> {
  const terms = extractSearchTerms(question);
  if (terms.length === 0) {
    return {
      answer: "I couldn't understand the question. Please try rephrasing it.",
      sourceMessages: [],
    };
  }

  const results = await findRelevantMessages(question, terms, accountIds);
  if (results.length === 0) {
    return {
      answer: "I couldn't find any relevant emails for your question. Try a different question or check your search terms.",
      sourceMessages: [],
    };
  }

  const bodies = await getMessageBodies(
    results.map((row) => ({ accountId: row.account_id, messageId: row.message_id })),
  );
  const context = results
    .map((row, index) => {
      const stored = bodies.find((b) => b.id === row.message_id && b.account_id === row.account_id);
      const body = stored ? promptBody(stored) : (row.snippet ?? "");
      return `[${index + 1}]\nFrom: ${promptSender(row)}\nDate: ${promptDate(row.date)}\nSubject: ${row.subject ?? "(no subject)"}\n\n${excerpt(body, terms)}`;
    })
    .join("\n---\n");

  return { answer: await callAskInbox(question, context), sourceMessages: results };
}
