import { getDb } from "@/services/db/connection";
import { sentByMeSql } from "@/services/accounts/sentByMe";
import { mergeThreads } from "@/services/db/threads";
import { extractEmailAddresses, normalizeEmail } from "@/utils/emailUtils";

/**
 * Rejoin conversations the provider split.
 *
 * Gmail groups by its own rules and gets it wrong often enough to notice: a
 * correspondent replying from Outlook or Apple Mail brings a new Message-ID
 * scheme and a rewritten subject ("AW: :"), and the exchange lands in two
 * threads. The RFC headers still say what replied to what, so this is not a
 * guess — a message whose In-Reply-To names a message in another thread means
 * the two are one conversation.
 *
 * It reuses the manual merge: nothing is rewritten, the join shows in the
 * thread with "Separate again", and a resync cannot lose anything.
 */

/** A message that replies across a conversation boundary, and both conversations. */
interface CrossLink {
  child_root: string;
  parent_root: string;
}

interface Conversation {
  id: string;
  last_message_at: number | null;
  binned: number;
}

/**
 * Find and apply every header-proven join for one account.
 *
 * Returns how many conversations were folded, so a caller can log it. Links
 * inside one conversation are skipped by the query, so this is safe to run
 * each sync. It follows the links of threads that are already merged too: a
 * group mail that several people answer splits again and again, and the reply
 * that ties two pieces together is often in a piece merged earlier. Leaving
 * those out kept such a conversation in pieces for good.
 *
 * A thread the user separated stays on its own.
 */
export async function linkSplitThreads(accountId: string): Promise<number> {
  const db = await getDb();

  const links = await db.select<CrossLink[]>(
    `SELECT DISTINCT COALESCE(child_t.merged_into, child_t.id) AS child_root,
            COALESCE(parent_t.merged_into, parent_t.id) AS parent_root
     FROM messages child
     JOIN messages parent
       ON parent.account_id = child.account_id
      AND parent.message_id_header = child.in_reply_to_header
     JOIN threads child_t
       ON child_t.account_id = child.account_id AND child_t.id = child.thread_id
     JOIN threads parent_t
       ON parent_t.account_id = parent.account_id AND parent_t.id = parent.thread_id
     WHERE child.account_id = $1
       AND child.in_reply_to_header IS NOT NULL
       AND child.in_reply_to_header <> ''
       AND child.thread_id <> parent.thread_id
       AND COALESCE(child_t.merged_into, child_t.id) <> COALESCE(parent_t.merged_into, parent_t.id)
       AND COALESCE(child_t.merged_by, '') <> 'separated'
       AND COALESCE(parent_t.merged_by, '') <> 'separated'`,
    [accountId],
  );

  if (links.length === 0) return 0;

  const roots = [...new Set(links.flatMap((link) => [link.child_root, link.parent_root]))];
  const conversations = await db.select<Conversation[]>(
    `SELECT t.id, t.last_message_at,
            EXISTS (SELECT 1 FROM thread_labels tl WHERE tl.account_id = t.account_id
                      AND tl.thread_id = t.id AND tl.label_id IN ('TRASH', 'SPAM')) AS binned
     FROM threads t
     WHERE t.account_id = $1 AND t.id IN (SELECT value FROM json_each($2))`,
    [accountId, JSON.stringify(roots)],
  );
  // Fold into the one that started earlier: a conversation is named by how it
  // began, and this keeps the choice stable however the rows arrive. An
  // auto-reply lying in Trash must not name one that is still in use.
  conversations.sort((a, b) =>
    a.binned - b.binned
    || (a.last_message_at ?? 0) - (b.last_message_at ?? 0)
    || a.id.localeCompare(b.id));

  let merged = 0;
  for (const [target, ...sources] of connected(conversations.map((c) => c.id), links)) {
    if (!target || sources.length === 0) continue;
    try {
      await mergeThreads(accountId, target, sources, "header");
      merged += sources.length;
    } catch (err) {
      console.error("Failed to rejoin split threads:", err);
    }
  }
  return merged;
}

/** The groups the links tie together, each in the order of `ids`. */
function connected(ids: string[], links: CrossLink[]): string[][] {
  const groupOf = new Map(ids.map((id) => [id, new Set([id])]));
  for (const link of links) {
    const a = groupOf.get(link.child_root);
    const b = groupOf.get(link.parent_root);
    if (!a || !b || a === b) continue;
    for (const id of b) {
      a.add(id);
      groupOf.set(id, a);
    }
  }
  return [...new Set(groupOf.values())].map((group) => ids.filter((id) => group.has(id)));
}

/**
 * Reply and forward prefixes, in the languages a European mailbox sees. Some
 * clients stack them ("AW: Re:") and some leave the separator behind ("Re: :"),
 * which is how one conversation ends up with two different subjects.
 */
const SUBJECT_PREFIX = /^\s*(?:(?:re|aw|fwd?|wg|antw|sv|vs|rif|ang|odp|betreff)\s*:\s*)+/i;

/** The subject two messages share once their clients stopped decorating it. */
export function normalizeSubject(subject: string | null): string {
  if (!subject) return "";
  let previous = subject;
  let stripped = subject.replace(SUBJECT_PREFIX, "");
  // Stacked prefixes come off one pass at a time
  while (stripped !== previous) {
    previous = stripped;
    stripped = stripped.replace(SUBJECT_PREFIX, "");
  }
  return stripped
    // A leftover separator from a stripped prefix, as in "Re: : Subject"
    .replace(/^[\s:>\-–—]+/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * How far apart two threads may be and still be the same conversation. A
 * monthly "Invoice" from the same sender is not one thread.
 */
const SUBJECT_MATCH_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** Subjects too generic to join two threads on their own. */
const GENERIC_SUBJECT = /^(hi|hello|hey|hallo|servus|moin|thanks|danke|fyi|info|update|invoice|rechnung|reminder|erinnerung|newsletter|question|frage|)$/i;

export interface SubjectCandidate {
  id: string;
  subject: string | null;
  last_message_at: number;
  peers: string | null;
  /** Messages in the thread written by the user. */
  own_count: number;
  /** Messages in the thread written by anyone else. */
  foreign_count: number;
}

/**
 * Whether two same-subject threads are one conversation.
 *
 * Both sides need the user *and* someone else. "The user wrote in it" alone
 * was not enough: a magic-link mail arrives *from the user's own address*
 * (the sender rewrites it), so every "Dein MatchMii-Login" counted as the
 * user's own words and the rule folded them together a second time. A
 * thread with only the user's address in it — however many messages — is a
 * notification stream, not an exchange.
 */
export function qualifiesForSubjectMerge(
  target: SubjectCandidate,
  candidate: SubjectCandidate,
  own: Set<string>,
  windowMs: number = SUBJECT_MATCH_WINDOW_MS,
): boolean {
  const isExchange = (t: SubjectCandidate) => t.own_count > 0 && t.foreign_count > 0;
  if (!isExchange(target) || !isExchange(candidate)) return false;
  if (Math.abs(candidate.last_message_at - target.last_message_at) > windowMs) return false;
  // The shared correspondent has to be someone other than the user — the
  // user is on every thread they are in, so counting them made any two of
  // their exchanges look like one
  const others = (t: SubjectCandidate) =>
    (t.peers ?? "").split(",").filter((p) => p && !own.has(p));
  const targetPeers = new Set(others(target));
  return others(candidate).some((peer) => targetPeers.has(peer));
}

/**
 * Join threads that share a normalised subject and a correspondent.
 *
 * The headers do not always link — a client can start a fresh Message-ID
 * chain, and then only the subject and the people on it say the exchange
 * continued. Deliberately narrower than it could be: the subject has to match
 * exactly once decoration is stripped, the two must be within a month, a bare
 * "Hallo" never qualifies — and the user must have written in both.
 *
 * That last one is what separates a conversation from a stream of
 * notifications. "Dein MatchMii-Login" arrives with the same subject from the
 * same sender every time, and a shared-correspondent test is trivially true
 * for it; the first version of this rule folded 243 such threads, login codes
 * and booking receipts among them, into their oldest sibling. Something the
 * user replied to is a conversation. Something that merely repeats is not.
 */
export async function linkThreadsBySubject(accountId: string): Promise<number> {
  const db = await getDb();

  const own = await ownAddressesFor(accountId);
  if (own.length === 0) return 0;
  const ownSet = new Set(own);
  const ownPlaceholders = own.map((_, i) => `$${i + 2}`).join(", ");

  const rows = await db.select<SubjectCandidate[]>(
    `SELECT t.id, t.subject, t.last_message_at,
            (SELECT GROUP_CONCAT(DISTINCT LOWER(m.from_address))
             FROM messages m
             WHERE m.account_id = t.account_id AND m.thread_id = t.id) AS peers,
            (SELECT COUNT(*) FROM messages m
             WHERE m.account_id = t.account_id AND m.thread_id = t.id
               AND ${sentByMeSql("m", ownPlaceholders)}) AS own_count,
            (SELECT COUNT(*) FROM messages m
             WHERE m.account_id = t.account_id AND m.thread_id = t.id
               AND NOT ${sentByMeSql("m", ownPlaceholders)}) AS foreign_count
     FROM threads t
     WHERE t.account_id = $1 AND t.merged_into IS NULL AND t.subject IS NOT NULL
       AND COALESCE(t.merged_by, '') <> 'separated'
     ORDER BY t.last_message_at ASC`,
    [accountId, ...own],
  );

  return mergeBySubject(accountId, rows, (a, b) => qualifiesForSubjectMerge(a, b, ownSet));
}

/** How many people besides the user make a mail a group mail. */
const GROUP_SIZE = 5;

export interface GroupMailCandidate {
  id: string;
  subject: string | null;
  last_message_at: number;
  /** Everyone who wrote in it, comma-separated. */
  authors: string | null;
  /** Everyone it went to, as raw headers. */
  recipients: string | null;
}

/**
 * Whether two same-subject threads are one round of group mail.
 *
 * Somebody sends the same mail to the same people twice, and each copy gets
 * its own answers. The user need not have written anything, so what tells it
 * from a notification stream is the people: both went to the same group, the
 * same person wrote in both, and in both somebody else answered.
 */
export function qualifiesForGroupMerge(
  target: GroupMailCandidate,
  candidate: GroupMailCandidate,
  own: Set<string>,
): boolean {
  if (Math.abs(candidate.last_message_at - target.last_message_at) > SUBJECT_MATCH_WINDOW_MS) return false;
  const people = (list: string | null) =>
    new Set(extractEmailAddresses(list).map(normalizeEmail).filter((address) => !own.has(address)));
  const [authorsA, authorsB] = [people(target.authors), people(candidate.authors)];
  if (authorsA.size < 2 || authorsB.size < 2) return false;
  if (![...authorsA].some((author) => authorsB.has(author))) return false;

  const groupA = new Set([...authorsA, ...people(target.recipients)]);
  const groupB = new Set([...authorsB, ...people(candidate.recipients)]);
  const shared = [...groupA].filter((person) => groupB.has(person)).length;
  return shared >= GROUP_SIZE && shared >= 0.75 * Math.max(groupA.size, groupB.size);
}

/** Join a group mail that was sent twice. See `qualifiesForGroupMerge`. */
export async function linkGroupMail(accountId: string): Promise<number> {
  const db = await getDb();
  const own = new Set(await ownAddressesFor(accountId));
  const recipients = "COALESCE(m.to_addresses, '') || ',' || COALESCE(m.cc_addresses, '')";
  // Counting the @ first keeps all other mail from being sent over
  const rows = await db.select<GroupMailCandidate[]>(
    `SELECT t.id, t.subject, t.last_message_at,
            GROUP_CONCAT(m.from_address) AS authors,
            GROUP_CONCAT(${recipients}) AS recipients
     FROM threads t
     JOIN messages m ON m.account_id = t.account_id AND m.thread_id = t.id AND m.is_read_receipt = 0
     WHERE t.account_id = $1 AND t.merged_into IS NULL AND t.subject IS NOT NULL
       AND COALESCE(t.merged_by, '') <> 'separated'
       AND NOT EXISTS (SELECT 1 FROM thread_labels tl WHERE tl.account_id = t.account_id
                         AND tl.thread_id = t.id AND tl.label_id IN ('TRASH', 'SPAM', 'DRAFT'))
     GROUP BY t.id
     HAVING COUNT(*) > 1
        AND MAX(LENGTH(${recipients}) - LENGTH(REPLACE(${recipients}, '@', ''))) >= ${GROUP_SIZE}
     ORDER BY t.last_message_at ASC`,
    [accountId],
  );
  return mergeBySubject(accountId, rows, (a, b) => qualifiesForGroupMerge(a, b, own));
}

/** Fold each thread into the oldest one with its subject, where `qualifies` agrees. */
async function mergeBySubject<T extends { id: string; subject: string | null }>(
  accountId: string,
  rows: T[],
  qualifies: (target: T, candidate: T) => boolean,
): Promise<number> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = normalizeSubject(row.subject);
    if (key.length < 6 || GENERIC_SUBJECT.test(key)) continue;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }

  let merged = 0;
  for (const [target, ...rest] of groups.values()) {
    if (!target) continue;
    const sources = rest.filter((candidate) => qualifies(target, candidate));
    if (sources.length === 0) continue;
    try {
      await mergeThreads(accountId, target.id, sources.map((s) => s.id), "subject");
      merged += sources.length;
    } catch (err) {
      console.error("Failed to join threads by subject:", err);
    }
  }
  return merged;
}

/** The account's address and its verified aliases, lowercased. */
async function ownAddressesFor(accountId: string): Promise<string[]> {
  const { getAllAccounts } = await import("@/services/db/accounts");
  const { collectOwnAddresses } = await import("@/services/accounts/ownAddresses");
  const accounts = await getAllAccounts();
  // collectOwnAddresses reads only id and email, which every account row has
  return collectOwnAddresses(
    accounts as unknown as Parameters<typeof collectOwnAddresses>[0],
    [accountId],
  );
}
