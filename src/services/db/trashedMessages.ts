import { sentByMeSql } from "@/services/accounts/sentByMe";
import { completeAddresses } from "@/services/search/searchParser";
import { getDb } from "./connection";

/*
 * Labels are kept per conversation, so on their own they can only say "all of
 * it is in Trash". `trashed_messages` lists the single messages that were
 * binned out of a conversation that otherwise stays. A conversation that is in
 * Trash as a whole carries the TRASH label and has no rows here.
 */

const isBinned = (alias: string) => `EXISTS (
  SELECT 1 FROM trashed_messages bin
  WHERE bin.account_id = ${alias}.account_id AND bin.message_id = ${alias}.id)`;

/** SQL: this message was not binned out of its conversation. */
export const notBinnedSql = (alias: string) => `NOT ${isBinned(alias)}`;

/** SQL: this message is in Trash, on its own or with its whole conversation. */
export const inTrashSql = (alias: string) => `(${isBinned(alias)} OR EXISTS (
  SELECT 1 FROM thread_labels binned_thread
  WHERE binned_thread.account_id = ${alias}.account_id
    AND binned_thread.thread_id = ${alias}.thread_id
    AND binned_thread.label_id = 'TRASH'))`;

/**
 * A message the user received. `sent_by_me` decides; one that sync has not
 * classified yet counts as received.
 */
export const receivedSql = (alias: string) => `${alias}.sent_by_me IS NOT 1`;

/** Ids of a conversation's messages, split by whether they are in Trash. */
export async function getMessageIdsByTrash(
  accountId: string,
  threadId: string,
): Promise<{ trashed: string[]; kept: string[] }> {
  const db = await getDb();
  const rows = await db.select<{ id: string; in_trash: number }[]>(
    `SELECT m.id, ${inTrashSql("m")} AS in_trash FROM messages m
     WHERE m.account_id = $1 AND m.thread_id = $2`,
    [accountId, threadId],
  );
  return {
    trashed: rows.filter((r) => r.in_trash).map((r) => r.id),
    kept: rows.filter((r) => !r.in_trash).map((r) => r.id),
  };
}

/**
 * The newest email of a conversation that is not in Trash. With `ownAddresses`
 * it is the newest one from somebody else, which is the email an inbox row
 * shows; a conversation the user only wrote in falls back to their own.
 */
export async function getNewestMessage(
  accountId: string,
  threadId: string,
  ownAddresses: string[] = [],
): Promise<(SenderMessage & { sender: string | null; emails: number }) | null> {
  const db = await getDb();
  const own = ownAddresses.map((_, i) => `$${i + 3}`).join(", ");
  const rows = await db.select<(SenderMessage & { sender: string | null; emails: number })[]>(
    `SELECT m.account_id, m.thread_id, m.id, COALESCE(NULLIF(m.from_name, ''), m.from_address) AS sender,
            COUNT(*) OVER () AS emails
     FROM messages m
     WHERE m.account_id = $1 AND m.thread_id = $2 AND m.is_read_receipt = 0 AND NOT ${inTrashSql("m")}
     ORDER BY ${own ? `${sentByMeSql("m", own)}, ` : ""}m.date DESC, m.id DESC LIMIT 1`,
    [accountId, threadId, ...ownAddresses],
  );
  return rows[0] ?? null;
}

/** The conversation's row describes what is left of it. */
async function refreshThreadSummary(accountId: string, threadId: string): Promise<void> {
  const db = await getDb();
  const left = `FROM messages m WHERE m.account_id = $1 AND m.thread_id = $2 AND ${notBinnedSql("m")}`;
  await db.execute(
    `UPDATE threads SET
       message_count = (SELECT COUNT(*) ${left}),
       last_message_at = (SELECT MAX(m.date) ${left}),
       snippet = (SELECT m.snippet ${left} ORDER BY m.date DESC, m.id DESC LIMIT 1),
       is_read = NOT EXISTS (SELECT 1 ${left} AND m.is_read = 0),
       is_starred = EXISTS (SELECT 1 ${left} AND m.is_starred = 1),
       has_attachments = EXISTS (SELECT 1 ${left} AND EXISTS (
         SELECT 1 FROM attachments a WHERE a.account_id = m.account_id AND a.message_id = m.id))
     WHERE account_id = $1 AND id = $2`,
    [accountId, threadId],
  );
}

/** Bin these messages and keep the rest of the conversation where it is. */
export async function binMessages(
  accountId: string,
  threadId: string,
  messageIds: string[],
): Promise<void> {
  const db = await getDb();
  for (const id of messageIds) {
    await db.execute(
      `INSERT OR IGNORE INTO trashed_messages (account_id, message_id)
       SELECT account_id, id FROM messages WHERE account_id = $1 AND thread_id = $2 AND id = $3`,
      [accountId, threadId, id],
    );
  }
  await refreshThreadSummary(accountId, threadId);
}

/**
 * After an IMAP sync, take the mail lying in the Trash folder out of the
 * conversations it was deleted from. Mirrors `settle_imap` in the mail helper.
 */
export async function binImapTrash(accountId: string, threadId: string): Promise<void> {
  const db = await getDb();
  const rows = await db.select<{ id: string; in_trash: number }[]>(
    `SELECT m.id, EXISTS (SELECT 1 FROM labels l WHERE l.account_id = m.account_id
       AND l.id = 'TRASH' AND l.imap_folder_path = m.imap_folder) AS in_trash
     FROM messages m WHERE m.account_id = $1 AND m.thread_id = $2`,
    [accountId, threadId],
  );
  const binned = rows.filter((r) => r.in_trash).map((r) => r.id);
  if (binned.length === 0 || binned.length === rows.length) return;
  await db.execute(
    "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'TRASH'",
    [accountId, threadId],
  );
  await binMessages(accountId, threadId, binned);
}

/** The messages binned on their own out of this conversation. */
export async function getBinnedMessageIds(accountId: string, threadId: string): Promise<string[]> {
  const db = await getDb();
  const rows = await db.select<{ message_id: string }[]>(
    `SELECT message_id FROM trashed_messages WHERE account_id = $1
       AND message_id IN (SELECT id FROM messages WHERE account_id = $1 AND thread_id = $2)`,
    [accountId, threadId],
  );
  return rows.map((r) => r.message_id);
}

/** Forget single binned messages: the conversation now shares one fate. */
export async function clearBinnedMessages(accountId: string, threadId: string): Promise<void> {
  const db = await getDb();
  await db.execute(
    `DELETE FROM trashed_messages WHERE account_id = $1
       AND message_id IN (SELECT id FROM messages WHERE account_id = $1 AND thread_id = $2)`,
    [accountId, threadId],
  );
}

/** Drop messages that are gone for good, and the conversation once it is empty. */
export async function deleteMessagesFromDb(
  accountId: string,
  threadId: string,
  messageIds: string[],
): Promise<void> {
  if (messageIds.length === 0) return;
  const db = await getDb();
  for (const id of messageIds) {
    await db.execute(
      "DELETE FROM messages WHERE account_id = $1 AND thread_id = $2 AND id = $3",
      [accountId, threadId, id],
    );
  }
  await db.execute(
    `DELETE FROM threads WHERE account_id = $1 AND id = $2
       AND NOT EXISTS (SELECT 1 FROM messages WHERE account_id = $1 AND thread_id = $2)`,
    [accountId, threadId],
  );
}

/**
 * SQL matching mail by its sender. A complete address means exactly that
 * address: matched loosely, `hello@x.com` also caught `sayhello@x.com` and
 * anyone whose display name mentions it. Anything shorter stays a search for
 * part of the name or address. Several complete addresses can be listed with
 * commas between them.
 */
export function senderMatchSql(alias: string, from: string, placeholder: string): string {
  const addresses = completeAddresses(from);
  if (addresses.length > 1) {
    return `instr(',' || LOWER(REPLACE(${placeholder}, ' ', '')) || ',', ',' || LOWER(TRIM(COALESCE(${alias}.from_address, ''))) || ',') > 0`;
  }
  return addresses.length === 1
    ? `LOWER(TRIM(COALESCE(${alias}.from_address, ''))) = LOWER(TRIM(${placeholder}))`
    : `(${alias}.from_address LIKE '%' || ${placeholder} || '%' OR ${alias}.from_name LIKE '%' || ${placeholder} || '%')`;
}

export interface SenderMessage {
  account_id: string;
  thread_id: string;
  id: string;
}

/**
 * Every message a sender wrote, in Trash or outside it. Drafts are left out:
 * they are the user's own unsent text.
 */
export async function getMessagesFromSender(
  accountIds: string[],
  from: string,
  { inTrash = false } = {},
): Promise<SenderMessage[]> {
  if (accountIds.length === 0 || !from.trim()) return [];
  const db = await getDb();
  const accounts = accountIds.map((_, i) => `$${i + 2}`).join(", ");
  return db.select<SenderMessage[]>(
    `SELECT m.account_id, m.thread_id, m.id FROM messages m
     WHERE ${senderMatchSql("m", from, "$1")} AND m.account_id IN (${accounts})
       AND ${inTrash ? "" : "NOT "}${inTrashSql("m")}
       AND NOT (
         EXISTS (SELECT 1 FROM thread_labels draft WHERE draft.account_id = m.account_id
                   AND draft.thread_id = m.thread_id AND draft.label_id = 'DRAFT')
         AND LOWER(COALESCE(m.from_address, '')) IN (
           SELECT LOWER(email) FROM accounts UNION SELECT LOWER(email) FROM send_as_aliases)
       )
     ORDER BY m.date DESC`,
    [from.trim(), ...accountIds],
  );
}
