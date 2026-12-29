import { useUndoStore } from "@/stores/undoStore";
import { getDb } from "./connection";
import { sentByMeSql } from "@/services/accounts/sentByMe";
import { isHostEntry, type PeopleScope } from "@/utils/peopleScope";
import { inTrashSql, notBinnedSql } from "./trashedMessages";

export interface DbMessage {
  id: string;
  account_id: string;
  thread_id: string;
  from_address: string | null;
  from_name: string | null;
  to_addresses: string | null;
  cc_addresses: string | null;
  bcc_addresses: string | null;
  reply_to: string | null;
  subject: string | null;
  snippet: string | null;
  date: number;
  is_read: number;
  is_starred: number;
  body_html: string | null;
  body_text: string | null;
  body_cached: number;
  raw_size: number | null;
  internal_date: number | null;
  list_unsubscribe: string | null;
  list_unsubscribe_post: string | null;
  auth_results: string | null;
  message_id_header: string | null;
  references_header: string | null;
  in_reply_to_header: string | null;
  imap_uid: number | null;
  imap_folder: string | null;
  disposition_notification_to: string | null;
  read_receipt_status: ReadReceiptStatus | null;
  read_receipt_count: number;
  read_receipt_last_at: number | null;
  /** 1 when the message is itself an MDN — machine chatter, not mail. */
  is_read_receipt: number;
  /** Where Sent placed it; see `IN_SENT` and migration 33. */
  in_sent?: number | null;
  /** 1 sent by the user, 0 received, null not decided. Read via `isSentByMe`. */
  sent_by_me?: number | null;
}

/**
 * How a read-receipt request was handled: "sent"/"dismissed" for requests the
 * user answered, "processed" for an incoming MDN already counted against the
 * original sent message.
 */
export type ReadReceiptStatus = "sent" | "dismissed" | "processed";

export async function getMessagesForThread(
  accountId: string,
  threadId: string,
): Promise<DbMessage[]> {
  return getMessagesForThreads(accountId, [threadId]);
}

/**
 * Messages for several threads at once, oldest first.
 *
 * One query rather than one per thread — the past-conversations list below a
 * thread can span dozens of them.
 *
 * Mail deleted out of a conversation is left out. With `trash` it is the other
 * way round and only what is in Trash comes back, unless nothing is.
 */
export async function getMessagesForThreads(
  accountId: string,
  threadIds: string[],
  { trash = false } = {},
): Promise<DbMessage[]> {
  if (threadIds.length === 0) return [];
  const db = await getDb();
  const placeholders = threadIds.map((_, i) => `$${i + 2}`).join(", ");
  const rows = await db.select<DbMessage[]>(
    `SELECT * FROM messages WHERE account_id = $1 AND thread_id IN (${placeholders})
       AND is_read_receipt = 0
       AND ${trash ? inTrashSql("messages") : notBinnedSql("messages")}
     ORDER BY date ASC`,
    [accountId, ...threadIds],
  );
  if (trash && rows.length === 0) return getMessagesForThreads(accountId, threadIds);
  const { hiddenMessageIds } = useUndoStore.getState();
  return hiddenMessageIds.size === 0 ? rows : rows.filter((m) => !hiddenMessageIds.has(m.id));
}

/** Where the next page of a people thread starts: just past this message. */
export interface PeopleCursor {
  date: number;
  id: string;
}

/**
 * Mail from any of the given senders or hosts, plus what the user wrote to
 * them, newest first, across mailboxes.
 *
 * This is deliberately a little wide — recipients are raw headers, so LIKE
 * also hits `notsam@acme.com` — and `messageInPeopleScope` settles it. Page on
 * the rows returned here, not on the ones that survive that check.
 *
 * Trash and spam stay out. A thread holding a draft that was never sent
 * contributes the other side's mail but not the draft.
 */
export async function getMessagesWithPeople(
  accountIds: string[],
  scope: PeopleScope,
  ownAddresses: string[],
  limit: number,
  before: PeopleCursor | null = null,
): Promise<DbMessage[]> {
  if (accountIds.length === 0 || scope.length === 0) return [];
  const db = await getDb();
  const { where, params, bind } = peopleFilter(accountIds, scope, ownAddresses);
  let page = "";
  if (before) {
    const date = bind(before.date);
    page = `AND (m.date < ${date} OR (m.date = ${date} AND m.id < ${bind(before.id)}))`;
  }

  // Bodies are only read for the page that is shown, not for every row sorted
  return db.select<DbMessage[]>(
    `SELECT * FROM messages WHERE rowid IN (
       SELECT m.rowid FROM messages m
       WHERE ${where} ${page}
       ORDER BY m.date DESC, m.id DESC
       LIMIT ${bind(limit)}
     )
     ORDER BY date DESC, id DESC`,
    params,
  );
}

export type PeopleMessage = Pick<DbMessage,
  "account_id" | "id" | "thread_id" | "from_address" | "to_addresses" | "cc_addresses" | "sent_by_me"
> & {
  /** May be text the user has not sent: its conversation holds a draft */
  maybe_draft: number;
};

/** All of what `getMessagesWithPeople` pages through, without the content. As wide as that. */
export async function getAllMessagesWithPeople(
  accountIds: string[],
  scope: PeopleScope,
  ownAddresses: string[],
): Promise<PeopleMessage[]> {
  if (accountIds.length === 0 || scope.length === 0) return [];
  const db = await getDb();
  const { where, params } = peopleFilter(accountIds, scope, ownAddresses);
  return db.select<PeopleMessage[]>(
    `SELECT m.account_id, m.id, m.thread_id, m.from_address, m.to_addresses, m.cc_addresses, m.sent_by_me,
            (m.sent_by_me IS NULL AND ${hasLabelSql("'DRAFT'")}) AS maybe_draft
     FROM messages m WHERE ${where} ORDER BY m.date DESC, m.id DESC`,
    params,
  );
}

const hasLabelSql = (labels: string) => `EXISTS (
           SELECT 1 FROM thread_labels tl
           WHERE tl.account_id = m.account_id AND tl.thread_id = m.thread_id
             AND tl.label_id IN (${labels})
         )`;

/** The condition behind a people thread, on `messages m`. */
function peopleFilter(accountIds: string[], scope: PeopleScope, ownAddresses: string[]) {
  const params: unknown[] = [];
  const bind = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  const contains = (column: string, placeholder: string) =>
    `LOWER(COALESCE(${column}, '')) LIKE ${placeholder} ESCAPE '\\'`;
  // `_` is common in addresses and a wildcard in LIKE
  const escape = (value: string) => value.replace(/[\\%_]/g, "\\$&");

  const accounts = accountIds.map(bind).join(", ");
  const fromThem: string[] = [];
  const toThem: string[] = [];
  for (const entry of scope) {
    if (isHostEntry(entry)) {
      fromThem.push(contains("m.from_address", bind(`%@${escape(entry)}`)));
      fromThem.push(contains("m.from_address", bind(`%.${escape(entry)}`)));
    } else {
      fromThem.push(`LOWER(COALESCE(m.from_address, '')) = ${bind(entry)}`);
    }
    const anywhere = bind(`%${escape(entry)}%`);
    toThem.push(contains("m.to_addresses", anywhere), contains("m.cc_addresses", anywhere));
  }
  const matches = [`(${fromThem.join(" OR ")})`];
  if (ownAddresses.length > 0) {
    const own = ownAddresses.map((address) => bind(address.toLowerCase())).join(", ");
    matches.push(`(${sentByMeSql("m", own)}
           AND (${toThem.join(" OR ")})
           AND (NOT ${hasLabelSql("'DRAFT'")} OR ${hasLabelSql("'SENT'")}))`);
  }

  return {
    params,
    bind,
    where: `m.account_id IN (${accounts})
         AND m.is_read_receipt = 0
         AND (${matches.join("\n           OR ")})
         AND NOT ${hasLabelSql("'TRASH', 'SPAM'")}
         AND ${notBinnedSql("m")}`,
  };
}

/** Just the text of the given messages, which may sit in different mailboxes. */
export async function getMessageBodies(
  messages: { accountId: string; messageId: string }[],
): Promise<Pick<DbMessage, "account_id" | "id" | "body_text" | "body_html" | "snippet">[]> {
  if (messages.length === 0) return [];
  const db = await getDb();
  const pairs = messages.map((_, i) => `($${i * 2 + 1}, $${i * 2 + 2})`).join(", ");
  return db.select(
    `SELECT account_id, id, body_text, body_html, snippet FROM messages
     WHERE (account_id, id) IN (VALUES ${pairs})`,
    messages.flatMap((m) => [m.accountId, m.messageId]),
  );
}

export async function upsertMessage(msg: {
  id: string;
  accountId: string;
  threadId: string;
  fromAddress: string | null;
  fromName: string | null;
  toAddresses: string | null;
  ccAddresses: string | null;
  bccAddresses: string | null;
  replyTo: string | null;
  subject: string | null;
  snippet: string | null;
  date: number;
  isRead: boolean;
  isStarred: boolean;
  bodyHtml: string | null;
  bodyText: string | null;
  rawSize: number | null;
  internalDate: number | null;
  listUnsubscribe?: string | null;
  listUnsubscribePost?: string | null;
  authResults?: string | null;
  messageIdHeader?: string | null;
  referencesHeader?: string | null;
  inReplyToHeader?: string | null;
  imapUid?: number | null;
  imapFolder?: string | null;
  dispositionNotificationTo?: string | null;
  /** Leave both out when the caller cannot tell; what is stored then stays. */
  inSent?: number | null;
  sentByMe?: boolean | null;
}): Promise<void> {
  const db = await getDb();
  await db.execute(
    `INSERT INTO messages (id, account_id, thread_id, from_address, from_name, to_addresses, cc_addresses, bcc_addresses, reply_to, subject, snippet, date, is_read, is_starred, body_html, body_text, body_cached, raw_size, internal_date, list_unsubscribe, list_unsubscribe_post, auth_results, message_id_header, references_header, in_reply_to_header, imap_uid, imap_folder, disposition_notification_to, in_sent, sent_by_me)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30)
     ON CONFLICT(account_id, id) DO UPDATE SET
       from_address = $4, from_name = $5, to_addresses = $6, cc_addresses = $7,
       bcc_addresses = $8, reply_to = $9, subject = $10, snippet = $11,
       date = $12, is_read = $13, is_starred = $14,
       body_html = COALESCE($15, body_html), body_text = COALESCE($16, body_text),
       body_cached = CASE WHEN $15 IS NOT NULL THEN 1 ELSE body_cached END,
       raw_size = $18, internal_date = $19, list_unsubscribe = $20, list_unsubscribe_post = $21,
       auth_results = $22, message_id_header = COALESCE($23, message_id_header),
       references_header = COALESCE($24, references_header),
       in_reply_to_header = COALESCE($25, in_reply_to_header),
       imap_uid = COALESCE($26, imap_uid), imap_folder = COALESCE($27, imap_folder),
       disposition_notification_to = COALESCE($28, disposition_notification_to),
       in_sent = CASE WHEN in_sent = 3 THEN 3 ELSE COALESCE($29, in_sent) END,
       sent_by_me = CASE WHEN in_sent = 3 THEN 1 ELSE COALESCE($30, sent_by_me) END`,
    [
      msg.id,
      msg.accountId,
      msg.threadId,
      msg.fromAddress,
      msg.fromName,
      msg.toAddresses,
      msg.ccAddresses,
      msg.bccAddresses,
      msg.replyTo,
      msg.subject,
      msg.snippet,
      msg.date,
      msg.isRead ? 1 : 0,
      msg.isStarred ? 1 : 0,
      msg.bodyHtml,
      msg.bodyText,
      msg.bodyHtml ? 1 : 0,
      msg.rawSize,
      msg.internalDate,
      msg.listUnsubscribe ?? null,
      msg.listUnsubscribePost ?? null,
      msg.authResults ?? null,
      msg.messageIdHeader ?? null,
      msg.referencesHeader ?? null,
      msg.inReplyToHeader ?? null,
      msg.imapUid ?? null,
      msg.imapFolder ?? null,
      msg.dispositionNotificationTo ?? null,
      msg.inSent ?? null,
      msg.sentByMe == null ? null : msg.sentByMe ? 1 : 0,
    ],
  );
}

/**
 * Record how the user handled a read-receipt request, so the prompt is not
 * shown again for the same message.
 */
export async function setReadReceiptStatus(
  accountId: string,
  messageId: string,
  status: ReadReceiptStatus,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    "UPDATE messages SET read_receipt_status = $1 WHERE account_id = $2 AND id = $3",
    [status, accountId, messageId],
  );
}

export async function deleteMessage(
  accountId: string,
  messageId: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    "DELETE FROM messages WHERE account_id = $1 AND id = $2",
    [accountId, messageId],
  );
}

export async function updateMessageThreadIds(
  accountId: string,
  messageIds: string[],
  threadId: string,
): Promise<void> {
  const db = await getDb();
  // SQLite variable limit is 999; process in chunks
  for (let i = 0; i < messageIds.length; i += 500) {
    const chunk = messageIds.slice(i, i + 500);
    const placeholders = chunk.map((_, idx) => `$${idx + 3}`).join(", ");
    await db.execute(
      `UPDATE messages SET thread_id = $1 WHERE account_id = $2 AND id IN (${placeholders})`,
      [threadId, accountId, ...chunk],
    );
  }
}

/** Fill a message body that was not cached during its original sync. */
export async function updateMissingMessageBody(
  accountId: string,
  messageId: string,
  bodyHtml: string | null,
  bodyText: string | null,
): Promise<void> {
  if (!bodyHtml && !bodyText) return;
  const db = await getDb();
  await db.execute(
    `UPDATE messages SET
       body_html = CASE WHEN body_html IS NULL OR body_html = '' THEN COALESCE($1, body_html) ELSE body_html END,
       body_text = CASE WHEN body_text IS NULL OR body_text = '' THEN COALESCE($2, body_text) ELSE body_text END,
       body_cached = 1
     WHERE account_id = $3 AND id = $4
       AND ((body_html IS NULL OR body_html = '') OR (body_text IS NULL OR body_text = ''))`,
    [bodyHtml, bodyText, accountId, messageId],
  );
}

export async function deleteAllMessagesForAccount(
  accountId: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    "DELETE FROM messages WHERE account_id = $1",
    [accountId],
  );
}

/**
 * Get recent messages the user wrote from an account.
 * Used for writing style analysis.
 */
export async function getRecentSentMessages(
  accountId: string,
  accountEmail: string,
  limit: number = 15,
): Promise<DbMessage[]> {
  const db = await getDb();
  return db.select<DbMessage[]>(
    `SELECT * FROM messages
     WHERE account_id = $1 AND ${sentByMeSql("messages", "LOWER($2)")}
       AND body_text IS NOT NULL AND LENGTH(body_text) > 50
     ORDER BY date DESC LIMIT $3`,
    [accountId, accountEmail, limit],
  );
}
