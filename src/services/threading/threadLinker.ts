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

  return foldLinked(accountId, links, "header");
}

/** Merge every group of conversations the links tie together. */
async function foldLinked(accountId: string, links: CrossLink[], reason: "header" | "subject"): Promise<number> {
  const db = await getDb();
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
      await mergeThreads(accountId, target, sources, reason);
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

/** One email, as far as the people on it are concerned. */
export interface PeopleMail {
  from_address: string | null;
  to_addresses: string | null;
  cc_addresses: string | null;
  date: number;
  /** Whether the user really sent it, see `isSentByMe`. */
  mine: number;
}

/** Everyone on the emails of one conversation that carry the same subject. */
export interface Correspondence {
  /** Who wrote, the user left out. */
  authors: Set<string>;
  /** Who a mail by somebody else went to, in To or Cc. */
  recipients: Set<string>;
  /** Who the user wrote to. */
  writtenTo: Set<string>;
  first: number;
  last: number;
}

/** Senders nobody corresponds with, whatever they put in To or Cc. */
const AUTOMATIC = /(^|[._+-])(no[._-]?reply|do[._-]?not[._-]?reply|notifications?|mailer-daemon|newsletter)([._+-]|@)/i;

export function correspondence(mails: PeopleMail[], own: ReadonlySet<string>): Correspondence {
  const result: Correspondence = {
    authors: new Set(), recipients: new Set(), writtenTo: new Set(), first: Infinity, last: -Infinity,
  };
  for (const mail of mails) {
    const from = normalizeEmail(mail.from_address ?? "");
    result.first = Math.min(result.first, mail.date);
    result.last = Math.max(result.last, mail.date);
    const isPerson = (address: string) => address !== "" && !own.has(address) && !AUTOMATIC.test(address);
    // `isPerson` also drops a server that sends in the user's name
    if (!mail.mine && isPerson(from)) result.authors.add(from);
    for (const header of [mail.to_addresses, mail.cc_addresses]) {
      for (const address of extractEmailAddresses(header).map(normalizeEmail)) {
        // A newsletter often names itself as the recipient
        if (address === from || !isPerson(address)) continue;
        result.recipients.add(address);
        if (mail.mine) result.writtenTo.add(address);
      }
    }
  }
  return result;
}

/** From this many people besides the user on, a mail is a group mail. */
const GROUP_SIZE = 2;

const overlap = (a: Set<string>, b: Set<string>) => [...a].filter((person) => b.has(person)).length;

/**
 * Whether two same-subject threads are one conversation, going by who is on
 * them. From, To and Cc count alike: people move between those fields with
 * every answer.
 *
 * Any of these says so:
 * - somebody wrote in one and is written to in the other,
 * - the user wrote to the same person in both, and somebody answered in one,
 * - both went to the same group, give or take a few people.
 *
 * A stream of notifications passes none of them. It repeats its subject and its
 * sender, but goes to one address, and nobody writes back. That also holds for
 * a server that sends its alerts through the user's own mailbox. Earlier rules
 * that only asked for a shared correspondent folded 243 login codes and
 * booking receipts into one.
 */
export function isSameConversation(a: Correspondence, b: Correspondence): boolean {
  if (Math.max(a.first, b.first) - Math.min(a.last, b.last) > SUBJECT_MATCH_WINDOW_MS) return false;
  if (overlap(a.authors, b.recipients) > 0 || overlap(b.authors, a.recipients) > 0) return true;
  if (a.authors.size + b.authors.size > 0 && overlap(a.writtenTo, b.writtenTo) > 0) return true;
  const groupA = new Set([...a.authors, ...a.recipients]);
  const groupB = new Set([...b.authors, ...b.recipients]);
  const shared = overlap(groupA, groupB);
  return shared >= GROUP_SIZE && shared >= 0.75 * Math.max(groupA.size, groupB.size);
}

/**
 * Join threads that have the same subject and the same people on them.
 *
 * The headers do not always link: a client can start a fresh Message-ID chain,
 * and somebody can send the same mail to a group twice. Then only the subject
 * and the people say that it is one conversation. The subject has to match
 * exactly once decoration is stripped, the two must be within a month, and a
 * bare "Hallo" never qualifies.
 */
export async function linkThreadsByPeople(accountId: string): Promise<number> {
  const own = await ownAddresses();
  if (own.length === 0) return 0;
  const db = await getDb();

  const threads = await db.select<{ id: string; root: string; subject: string }[]>(
    `SELECT t.id, COALESCE(t.merged_into, t.id) AS root, t.subject
     FROM threads t
     WHERE t.account_id = $1 AND t.subject IS NOT NULL
       AND COALESCE(t.merged_by, '') <> 'separated'
       AND NOT EXISTS (SELECT 1 FROM thread_labels tl WHERE tl.account_id = t.account_id
                         AND tl.thread_id = t.id AND tl.label_id IN ('TRASH', 'SPAM', 'DRAFT'))`,
    [accountId],
  );
  // Subject, then conversation, then the threads of it that carry the subject
  const bySubject = new Map<string, Map<string, string[]>>();
  for (const { id, root, subject } of threads) {
    const key = normalizeSubject(subject);
    if (key.length < 6 || GENERIC_SUBJECT.test(key)) continue;
    const roots = bySubject.get(key) ?? new Map<string, string[]>();
    roots.set(root, [...(roots.get(root) ?? []), id]);
    bySubject.set(key, roots);
  }
  // Only subjects that occur twice are worth reading the addresses for
  const groups = [...bySubject.values()].filter((roots) => roots.size > 1);
  if (groups.length === 0) return 0;

  const ownPlaceholders = own.map((_, i) => `$${i + 3}`).join(", ");
  const mails = await db.select<(PeopleMail & { thread_id: string })[]>(
    `SELECT m.thread_id, m.from_address, m.to_addresses, m.cc_addresses, m.date,
            ${sentByMeSql("m", ownPlaceholders)} AS mine
     FROM messages m
     WHERE m.account_id = $1 AND m.is_read_receipt = 0
       AND m.thread_id IN (SELECT value FROM json_each($2))`,
    [accountId, JSON.stringify(groups.flatMap((roots) => [...roots.values()].flat())), ...own],
  );
  const byThread = new Map<string, PeopleMail[]>();
  for (const mail of mails) {
    const list = byThread.get(mail.thread_id);
    if (list) list.push(mail);
    else byThread.set(mail.thread_id, [mail]);
  }

  const ownSet = new Set(own);
  const links: CrossLink[] = [];
  for (const roots of groups) {
    const parts = [...roots].map(([root, ids]) =>
      ({ root, people: correspondence(ids.flatMap((id) => byThread.get(id) ?? []), ownSet) }));
    parts.forEach((a, i) => {
      for (const b of parts.slice(i + 1)) {
        if (isSameConversation(a.people, b.people)) links.push({ child_root: b.root, parent_root: a.root });
      }
    });
  }
  return links.length === 0 ? 0 : foldLinked(accountId, links, "subject");
}

/** Every address of the user, lowercased: mail between two accounts has nobody else on it. */
async function ownAddresses(): Promise<string[]> {
  const { getAllAccounts } = await import("@/services/db/accounts");
  const { collectOwnAddresses } = await import("@/services/accounts/ownAddresses");
  const accounts = await getAllAccounts();
  // collectOwnAddresses reads only id and email, which every account row has
  return collectOwnAddresses(
    accounts as unknown as Parameters<typeof collectOwnAddresses>[0],
    accounts.map((account) => account.id),
  );
}
