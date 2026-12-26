import type { DbScheduledEmail } from "@/services/db/scheduledEmails";
import type { ComposerDraft } from "@/stores/composerStore";
import type { EmailAttachment } from "./emailBuilder";
import { stripSignature } from "./signatureBlock";

export function splitAddresses(value: string | null): string[] {
  return (value ?? "")
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);
}

/** A stored scheduled mail as the composer had it. */
export function scheduledEmailToDraft(email: DbScheduledEmail): ComposerDraft {
  const attachments = email.attachment_paths
    ? (JSON.parse(email.attachment_paths) as EmailAttachment[])
    : [];

  return {
    // A forward has a thread too, but answers no message
    mode: email.reply_to_message_id ? "reply" : "new",
    to: splitAddresses(email.to_addresses),
    cc: splitAddresses(email.cc_addresses),
    bcc: splitAddresses(email.bcc_addresses),
    subject: email.subject ?? "",
    bodyHtml: stripSignature(email.body_html),
    threadId: email.thread_id,
    inReplyToMessageId: email.reply_to_message_id,
    originalRecipients: [],
    fromEmail: email.from_email,
    accountId: email.account_id,
    draftId: null,
    attachments: attachments.map((a) => {
      const bytes = Uint8Array.from(atob(a.content), (c) => c.charCodeAt(0));
      return {
        id: crypto.randomUUID(),
        file: new File([bytes], a.filename, { type: a.mimeType }),
        filename: a.filename,
        mimeType: a.mimeType,
        size: bytes.length,
        content: a.content,
      };
    }),
    requestReadReceipt: email.request_read_receipt === 1,
  };
}
