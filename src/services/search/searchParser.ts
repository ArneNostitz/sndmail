/**
 * Parses search query strings with operator support.
 * Supported operators: from:, to:, subject:, has:attachment, is:unread, is:read,
 * is:starred, before:, after:, label:
 */

export interface ParsedSearchQuery {
  freeText: string;
  from?: string;
  to?: string;
  subject?: string;
  hasAttachment?: boolean;
  isUnread?: boolean;
  isRead?: boolean;
  isStarred?: boolean;
  before?: number; // epoch milliseconds, the unit of messages.date
  after?: number;  // epoch milliseconds
  label?: string;
}

const FULL_ADDRESS = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/**
 * The complete addresses in a `from:` value, which may list several separated
 * by commas. Empty when any part is only a fragment: that is a looser search.
 */
export function completeAddresses(from: string | undefined): string[] {
  const parts = (from ?? "").split(",").map((part) => part.trim().toLowerCase());
  return parts.every((part) => FULL_ADDRESS.test(part)) ? [...new Set(parts)] : [];
}

/** The search for everything these addresses sent, the same for any order. */
export function senderQuery(addresses: string[]): string {
  return `from:${[...new Set(addresses.map((a) => a.trim().toLowerCase()))].sort().join(",")}`;
}

/** Whose mail a search lists, when it asks for complete addresses and nothing else. */
export function searchedSenders(query: string): string[] {
  const senders = completeAddresses(parseSearchQuery(query).from);
  return senders.length > 0 && senderQuery(senders) === query.trim().toLowerCase() ? senders : [];
}

const OPERATOR_REGEX = /(?:^|\s)(from|to|subject|has|is|before|after|label):\s*(?:"([^"]+)"|(\S+))/gi;

/**
 * Parse a date string like YYYY/MM/DD or YYYY-MM-DD into epoch milliseconds —
 * the unit `messages.date` is stored in. Seconds here once made `after:` match
 * the whole mailbox and `before:` nothing at all.
 * Returns undefined if the string is not a valid date.
 */
function parseDateToTimestamp(dateStr: string): number | undefined {
  const normalized = dateStr.replace(/-/g, "/");
  const parts = normalized.split("/");
  if (parts.length !== 3) return undefined;
  const year = parseInt(parts[0]!, 10);
  const month = parseInt(parts[1]!, 10);
  const day = parseInt(parts[2]!, 10);
  if (isNaN(year) || isNaN(month) || isNaN(day)) return undefined;
  const date = new Date(year, month - 1, day);
  if (isNaN(date.getTime())) return undefined;
  return date.getTime();
}

export function parseSearchQuery(input: string): ParsedSearchQuery {
  const result: ParsedSearchQuery = { freeText: "" };

  // Extract operators and collect remaining free text
  let remaining = input;
  let match: RegExpExecArray | null;

  // Reset regex lastIndex
  OPERATOR_REGEX.lastIndex = 0;

  const matches: { start: number; end: number }[] = [];

  while ((match = OPERATOR_REGEX.exec(input)) !== null) {
    const operator = match[1]!.toLowerCase();
    const value = match[2] ?? match[3] ?? "";

    matches.push({ start: match.index, end: match.index + match[0].length });

    switch (operator) {
      case "from":
        result.from = value;
        break;
      case "to":
        result.to = value;
        break;
      case "subject":
        result.subject = value;
        break;
      case "has":
        if (value.toLowerCase() === "attachment") {
          result.hasAttachment = true;
        }
        break;
      case "is":
        switch (value.toLowerCase()) {
          case "unread":
            result.isUnread = true;
            break;
          case "read":
            result.isRead = true;
            break;
          case "starred":
            result.isStarred = true;
            break;
        }
        break;
      case "before": {
        const ts = parseDateToTimestamp(value);
        if (ts !== undefined) result.before = ts;
        break;
      }
      case "after": {
        const ts = parseDateToTimestamp(value);
        if (ts !== undefined) result.after = ts;
        break;
      }
      case "label":
        result.label = value;
        break;
    }
  }

  // Build free text by removing matched operator segments
  // Process matches in reverse to preserve indices
  remaining = input;
  for (let i = matches.length - 1; i >= 0; i--) {
    const m = matches[i]!;
    remaining = remaining.slice(0, m.start) + remaining.slice(m.end);
  }

  result.freeText = remaining.replace(/\s+/g, " ").trim();
  return result;
}

/**
 * Returns true if the query string contains any search operators.
 */
export function hasSearchOperators(query: string): boolean {
  OPERATOR_REGEX.lastIndex = 0;
  return OPERATOR_REGEX.test(query);
}
