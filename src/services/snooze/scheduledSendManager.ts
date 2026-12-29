import {
  claimScheduledEmail,
  failInterruptedScheduledEmails,
  getPendingScheduledEmails,
  updateScheduledEmailStatus,
  type DbScheduledEmail,
} from "../db/scheduledEmails";
import { sendEmail } from "../emailActions";
import { getAccount } from "../db/accounts";
import { createBackgroundChecker } from "../backgroundCheckers";
import { resolveReplyHeaders, resolveSenderName } from "../composer/outgoingHeaders";
import { buildRawEmail, type EmailAttachment } from "@/utils/emailBuilder";
import { splitAddresses } from "@/utils/scheduledDraft";
import { errorMessage, reportError } from "@/stores/toastStore";
import { useUIStore } from "@/stores/uiStore";

let recovered = false;

const openScheduledEmails = {
  label: "View",
  run: () => useUIStore.getState().openSettings("composing"),
};

/** Send what is due. */
export async function checkScheduledEmails(): Promise<void> {
  // Only before this session's first run: later, "sending" means just that
  if (!recovered) {
    const interrupted = await failInterruptedScheduledEmails();
    recovered = true;
    if (interrupted > 0) {
      reportError(
        "A scheduled email may not have been sent",
        "sndMail closed while sending it. Check your Sent folder before you send it again.",
        openScheduledEmails,
      );
    }
  }

  for (const email of await getPendingScheduledEmails()) {
    // Deleted or opened for editing since the list was read, or already taken
    if (!(await claimScheduledEmail(email.id))) continue;

    try {
      await send(email);
    } catch (err) {
      await updateScheduledEmailStatus(email.id, "failed", errorMessage(err));
      reportError("Scheduled email not sent", err, openScheduledEmails);
      window.dispatchEvent(new Event("sndmail-scheduled-changed"));
      continue;
    }

    // Outside the try: it has left, so a failure here must not mark it unsent
    await updateScheduledEmailStatus(email.id, "sent");
    window.dispatchEvent(new Event("sndmail-scheduled-changed"));
  }
}

async function send(email: DbScheduledEmail): Promise<void> {
  const account = await getAccount(email.account_id);
  if (!account) throw new Error("The account it was to be sent from no longer exists");

  // An unreadable attachment list throws: better unsent than sent without them
  const attachments = email.attachment_paths
    ? (JSON.parse(email.attachment_paths) as EmailAttachment[])
    : undefined;
  const cc = splitAddresses(email.cc_addresses);
  const bcc = splitAddresses(email.bcc_addresses);

  const from = email.from_email ?? account.email;
  const raw = buildRawEmail({
    from,
    fromName: await resolveSenderName(email.account_id, from, {
      email: account.email,
      displayName: account.display_name,
    }),
    to: splitAddresses(email.to_addresses),
    cc: cc.length > 0 ? cc : undefined,
    bcc: bcc.length > 0 ? bcc : undefined,
    subject: email.subject ?? "",
    htmlBody: email.body_html,
    // Forwards are stored without an original, so this never marks one a reply
    ...(await resolveReplyHeaders(email.account_id, "reply", email.reply_to_message_id)),
    threadId: email.thread_id ?? undefined,
    requestReadReceipt: email.request_read_receipt === 1 || undefined,
    attachments,
  });

  // Works for every account type. Without a connection the offline queue takes
  // the mail over and reports a failure itself.
  const result = await sendEmail(email.account_id, raw, email.thread_id ?? undefined);
  if (!result.success) throw new Error(result.error ?? "The server refused the message");
}

const scheduledSendChecker = createBackgroundChecker("ScheduledSend", checkScheduledEmails);
export const startScheduledSendChecker = scheduledSendChecker.start;
export const stopScheduledSendChecker = scheduledSendChecker.stop;
