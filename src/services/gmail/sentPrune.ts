import type { DbMessage } from "@/services/db/messages";
import { classifyGmailMessage, isSentByMe } from "@/services/accounts/sentByMe";

/**
 * Apply the rule to threads already in the database.
 *
 * Runs each sync over every thread carrying both INBOX and SENT — a small
 * set — and drops SENT where nothing in the thread was written by the user
 * to someone else. Returns how many threads moved out of Sent.
 */
export async function pruneRelayedSentLabels(
  accountId: string,
  ownAddresses: Set<string>,
): Promise<number> {
  if (ownAddresses.size === 0) return 0;
  const { getDb } = await import("@/services/db/connection");
  const { removeThreadLabel } = await import("@/services/db/threads");
  const db = await getDb();

  const threads = await db.select<{ thread_id: string }[]>(
    `SELECT s.thread_id FROM thread_labels s
     JOIN thread_labels i ON i.account_id = s.account_id AND i.thread_id = s.thread_id AND i.label_id = 'INBOX'
     WHERE s.account_id = $1 AND s.label_id = 'SENT'`,
    [accountId],
  );
  if (threads.length === 0) return 0;

  let pruned = 0;
  for (const { thread_id } of threads) {
    const messages = await db.select<Pick<DbMessage, "sent_by_me" | "from_address" | "to_addresses" | "cc_addresses" | "bcc_addresses">[]>(
      "SELECT sent_by_me, from_address, to_addresses, cc_addresses, bcc_addresses FROM messages WHERE account_id = $1 AND thread_id = $2",
      [accountId, thread_id],
    );
    // A row stored before verdicts were has no labels of its own, only the
    // thread's: take it for both sent and delivered, the doubtful case
    const keep = messages.some((m) => m.sent_by_me == null
      ? isSentByMe(m, ownAddresses) && classifyGmailMessage({
          labelIds: ["SENT", "INBOX"],
          fromAddress: m.from_address,
          toAddresses: m.to_addresses,
          ccAddresses: m.cc_addresses,
          bccAddresses: m.bcc_addresses,
        }, ownAddresses).sentByMe
      : m.sent_by_me === 1);
    if (!keep) {
      await removeThreadLabel(accountId, thread_id, "SENT");
      pruned++;
    }
  }
  return pruned;
}

const OWN_TTL_MS = 60_000;
const ownCache = new Map<string, { at: number; own: Set<string> }>();

/**
 * The user's addresses for an account, remembered for a minute. The check
 * runs once per thread per sync, and the alias table does not change that
 * often.
 */
export async function cachedOwnAddresses(accountId: string): Promise<Set<string>> {
  const hit = ownCache.get(accountId);
  if (hit && Date.now() - hit.at < OWN_TTL_MS) return hit.own;
  const { getAllAccounts } = await import("@/services/db/accounts");
  const { collectOwnAddresses } = await import("@/services/accounts/ownAddresses");
  const accounts = await getAllAccounts();
  const list = await collectOwnAddresses(
    accounts as unknown as Parameters<typeof collectOwnAddresses>[0],
    [accountId],
  );
  const own = new Set(list.map((a) => a.toLowerCase()));
  ownCache.set(accountId, { at: Date.now(), own });
  return own;
}
