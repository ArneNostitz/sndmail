import { boolToInt, getDb, selectFirstBy } from "./connection";
import { getCurrentUnixTimestamp } from "@/utils/timestamp";

export interface DbScheduledEmail {
  id: string;
  account_id: string;
  to_addresses: string;
  cc_addresses: string | null;
  bcc_addresses: string | null;
  subject: string | null;
  body_html: string;
  reply_to_message_id: string | null;
  thread_id: string | null;
  scheduled_at: number;
  signature_id: string | null;
  attachment_paths: string | null;
  status: string;
  created_at: number;
  /** Null for mail scheduled before the chosen sender was stored. */
  from_email: string | null;
  request_read_receipt: number;
  error_message: string | null;
}

export type ScheduledEmailSummary = Pick<
  DbScheduledEmail,
  "id" | "to_addresses" | "subject" | "scheduled_at" | "status" | "error_message"
>;

export async function getPendingScheduledEmails(): Promise<DbScheduledEmail[]> {
  const db = await getDb();
  const now = getCurrentUnixTimestamp();
  return db.select<DbScheduledEmail[]>(
    "SELECT * FROM scheduled_emails WHERE status = 'pending' AND scheduled_at <= $1 ORDER BY scheduled_at ASC",
    [now],
  );
}

/** Waiting and failed mail of every account. Leaves out bodies and attachments. */
export async function listScheduledEmails(): Promise<ScheduledEmailSummary[]> {
  const db = await getDb();
  return db.select<ScheduledEmailSummary[]>(
    `SELECT id, to_addresses, subject, scheduled_at, status, error_message
     FROM scheduled_emails WHERE status IN ('pending', 'failed') ORDER BY scheduled_at ASC`,
  );
}

export async function getScheduledEmail(id: string): Promise<DbScheduledEmail | null> {
  return selectFirstBy<DbScheduledEmail>("SELECT * FROM scheduled_emails WHERE id = $1", [id]);
}

export async function insertScheduledEmail(email: {
  accountId: string;
  fromEmail: string;
  toAddresses: string;
  ccAddresses: string | null;
  bccAddresses: string | null;
  subject: string | null;
  bodyHtml: string;
  replyToMessageId: string | null;
  threadId: string | null;
  scheduledAt: number;
  /** JSON array of {filename, mimeType, content}. */
  attachments: string | null;
  requestReadReceipt: boolean;
}): Promise<string> {
  const db = await getDb();
  const id = crypto.randomUUID();
  await db.execute(
    `INSERT INTO scheduled_emails (id, account_id, to_addresses, cc_addresses, bcc_addresses, subject, body_html, reply_to_message_id, thread_id, scheduled_at, attachment_paths, from_email, request_read_receipt)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      id,
      email.accountId,
      email.toAddresses,
      email.ccAddresses,
      email.bccAddresses,
      email.subject,
      email.bodyHtml,
      email.replyToMessageId,
      email.threadId,
      email.scheduledAt,
      email.attachments,
      email.fromEmail,
      boolToInt(email.requestReadReceipt),
    ],
  );
  return id;
}

/** Take a waiting mail for sending. False when it was deleted or taken meanwhile. */
export async function claimScheduledEmail(id: string): Promise<boolean> {
  const db = await getDb();
  const result = await db.execute(
    "UPDATE scheduled_emails SET status = 'sending' WHERE id = $1 AND status = 'pending'",
    [id],
  );
  return result.rowsAffected === 1;
}

/**
 * Mail the app was quit in the middle of sending. It may have left, so it is
 * marked failed rather than sent again.
 *
 * @returns how many there were
 */
export async function failInterruptedScheduledEmails(): Promise<number> {
  const db = await getDb();
  const result = await db.execute(
    "UPDATE scheduled_emails SET status = 'failed', error_message = $1 WHERE status = 'sending'",
    ["sndMail closed while sending this. It may already have been sent."],
  );
  return result.rowsAffected;
}

export async function updateScheduledEmailStatus(
  id: string,
  status: "sent" | "failed",
  errorMessage?: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    "UPDATE scheduled_emails SET status = $1, error_message = $2 WHERE id = $3",
    [status, errorMessage ?? null, id],
  );
}

/** False when it is being sent right now, or already was. */
export async function deleteScheduledEmail(id: string): Promise<boolean> {
  const db = await getDb();
  const result = await db.execute(
    "DELETE FROM scheduled_emails WHERE id = $1 AND status IN ('pending', 'failed')",
    [id],
  );
  return result.rowsAffected === 1;
}
