import type { DbMessage } from "@/services/db/messages";
import { extractEmailAddresses, normalizeEmail } from "@/utils/emailUtils";

/** What has to be known about a message to say who sent it. */
export type SentByMeMessage = Pick<DbMessage, "from_address"> & Partial<Pick<DbMessage, "sent_by_me">>;

/**
 * Whether the user sent this message. The only place that decides it.
 *
 * The From header alone cannot: a server can send mail in the user's name,
 * and one address can both send and receive. Sync records whether the message
 * was in the Sent folder, and that verdict wins. Comparing addresses is the
 * fallback for drafts and for mail the sync has not classified yet.
 */
export function isSentByMe(message: SentByMeMessage, ownAddresses: ReadonlySet<string>): boolean {
  if (message.sent_by_me === 0 || message.sent_by_me === 1) return message.sent_by_me === 1;
  return !!message.from_address && ownAddresses.has(normalizeEmail(message.from_address));
}

/**
 * `isSentByMe` as a SQL condition on the messages table aliased `alias`.
 * `ownPlaceholders` stands for the user's lowercased addresses.
 */
export function sentByMeSql(alias: string, ownPlaceholders: string): string {
  return `COALESCE(${alias}.sent_by_me, LOWER(TRIM(COALESCE(${alias}.from_address, ''))) IN (${ownPlaceholders}))`;
}

/** Values of `messages.in_sent`; see migration 33. */
export const IN_SENT = { no: 0, sent: 1, sentAndInbox: 2, sentFromApp: 3 } as const;

export interface GmailSentMessage {
  labelIds: string[];
  fromAddress: string | null;
  toAddresses: string | null;
  ccAddresses: string | null;
  bccAddresses: string | null;
}

/**
 * Classify a Gmail message by its labels. Mirrors `gmail_sent_by_me` in
 * `src-tauri/src/worker/mail/sent.rs`, which does this wherever the
 * background helper syncs; keep the two in step.
 *
 * In Sent means the user sent it, with one exception. Gmail also files mail
 * there that an app relayed through the account, and that mail is delivered
 * straight back: it is addressed to nobody but the user, or it sits in the
 * inbox under somebody else's From.
 */
export function classifyGmailMessage(
  message: GmailSentMessage,
  own: ReadonlySet<string>,
): { inSent: number | null; sentByMe: boolean | null } {
  if (message.labelIds.includes("DRAFT")) return { inSent: null, sentByMe: null };
  if (!message.labelIds.includes("SENT")) return { inSent: IN_SENT.no, sentByMe: false };

  const deliveredBack = message.labelIds.includes("INBOX");
  const inSent = deliveredBack ? IN_SENT.sentAndInbox : IN_SENT.sent;
  const fromMe = !!message.fromAddress && own.has(normalizeEmail(message.fromAddress));
  const recipients = [message.toAddresses, message.ccAddresses, message.bccAddresses]
    .flatMap((header) => extractEmailAddresses(header))
    .map(normalizeEmail);
  // Bcc-only mail submitted by a client that stripped the Bcc header
  if (recipients.length === 0) return { inSent, sentByMe: fromMe && !deliveredBack };
  const reachedOthers = recipients.some((address) => !own.has(address));
  return { inSent, sentByMe: reachedOthers && (fromMe || !deliveredBack) };
}

/**
 * Classify an IMAP message by the folder it is in. Sent and Inbox are proof.
 * Mail filed anywhere else lost its proof and falls back to its address.
 */
export function classifyImapMessage(labelIds: string[]): { inSent: number | null; sentByMe: boolean | null } {
  if (labelIds.includes("DRAFT")) return { inSent: null, sentByMe: null };
  if (labelIds.includes("SENT")) return { inSent: IN_SENT.sent, sentByMe: true };
  return { inSent: IN_SENT.no, sentByMe: labelIds.includes("INBOX") ? false : null };
}
