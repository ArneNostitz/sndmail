import { getDb } from "@/services/db/connection";
import { applyFiltersToMessages } from "@/services/filters/filterEngine";
import { applySmartLabelsToMessages } from "@/services/smartLabels/smartLabelManager";
import { categorizeByRules } from "@/services/categorization/ruleEngine";
import { getThreadCategoryWithManual, setThreadCategory } from "@/services/db/threadCategories";
import { categorizeNewThreads } from "@/services/ai/categorizationManager";
import { getSetting } from "@/services/db/settings";
import { getBundleRule, holdThread, getNextDeliveryTime } from "@/services/db/bundleRules";
import { archiveThread } from "@/services/emailActions";
import { cachedOwnAddresses } from "@/services/gmail/sentPrune";
import { linkGroupMail, linkSplitThreads, linkThreadsBySubject } from "@/services/threading/threadLinker";
import { backfillStoredReadReceipts } from "@/services/email/readReceipts";
import { reportError } from "@/stores/toastStore";
import type { ParsedMessage } from "@/services/gmail/messageParser";

interface QueuedMessage {
  account_id: string;
  provider: string | null;
  message_id: string;
  thread_id: string | null;
  from_address: string | null;
  from_name: string | null;
  to_addresses: string | null;
  cc_addresses: string | null;
  bcc_addresses: string | null;
  reply_to: string | null;
  subject: string | null;
  snippet: string | null;
  date: number | null;
  is_read: number | null;
  is_starred: number | null;
  body_html: string | null;
  body_text: string | null;
  raw_size: number | null;
  internal_date: number | null;
  list_unsubscribe: string | null;
  list_unsubscribe_post: string | null;
  auth_results: string | null;
  message_id_header: string | null;
  in_reply_to_header: string | null;
  references_header: string | null;
  disposition_notification_to: string | null;
  label_ids: string | null;
  attachment_count: number;
}

let draining = false;

/** Whether the conversations split before this start have been looked at. */
let linkedAtStart = false;

/** A row that keeps failing is dropped, so it cannot hold up the mail behind it. */
const MAX_ATTEMPTS = 3;
const attempts = new Map<string, number>();

/** Muted threads the server refused to archive; asking every drain would not help. */
const refusedMuted = new Set<string>();

/**
 * Auto-archive and delivery schedules, for one newly arrived message.
 * Returns whether the thread list changed.
 */
async function archiveOrHold(row: QueuedMessage, threadId: string, category: string, labels: string[]): Promise<boolean> {
  if (row.provider !== "gmail_api" || category === "Primary" || !labels.includes("INBOX")) return false;
  const own = await cachedOwnAddresses(row.account_id);
  if (own.has((row.from_address ?? "").toLowerCase())) return false;

  let changed = false;
  const autoArchive = (await getSetting("auto_archive_categories"))?.split(",").map((s) => s.trim()) ?? [];
  if (autoArchive.includes(category)) {
    // A refusal is reported by archiveThread itself
    await archiveThread(row.account_id, threadId, []);
    changed = true;
  }
  const rule = await getBundleRule(row.account_id, category);
  if (rule?.delivery_enabled && rule.delivery_schedule) {
    await holdThread(row.account_id, threadId, category, getNextDeliveryTime(JSON.parse(rule.delivery_schedule)));
    changed = true;
  }
  return changed;
}

/**
 * The helper never queues mail for a muted thread, so look for the result
 * instead: a muted thread that is back in the inbox.
 */
async function archiveMutedThreads(): Promise<boolean> {
  const db = await getDb();
  const muted = await db.select<{ account_id: string; id: string }[]>(`
    SELECT t.account_id, t.id FROM threads t
    JOIN accounts a ON a.id = t.account_id AND a.provider = 'gmail_api'
    JOIN thread_labels tl ON tl.account_id = t.account_id AND tl.thread_id = t.id AND tl.label_id = 'INBOX'
    WHERE t.is_muted = 1
  `);
  let changed = false;
  for (const thread of muted) {
    const key = `${thread.account_id}/${thread.id}`;
    if (refusedMuted.has(key)) continue;
    const result = await archiveThread(thread.account_id, thread.id, []);
    if (result.success) changed = true;
    else refusedMuted.add(key);
  }
  return changed;
}

/** Finish UI-owned rules for worker-delivered mail when the main app is open. */
export async function drainWorkerPostprocessQueue(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    const db = await getDb();
    // The helper creates this table after validating the main schema. A fresh
    // installation can reach this observer before the helper finishes startup.
    const rows = await db.select<QueuedMessage[]>(`
      SELECT q.account_id, q.message_id, m.thread_id, m.from_address, m.from_name,
             (SELECT provider FROM accounts WHERE id = q.account_id) AS provider,
             m.to_addresses, m.cc_addresses, m.bcc_addresses, m.reply_to,
             m.subject, m.snippet, m.date, m.is_read, m.is_starred,
             m.body_html, m.body_text, m.raw_size, m.internal_date,
             m.list_unsubscribe, m.list_unsubscribe_post, m.auth_results,
             m.message_id_header, m.in_reply_to_header, m.references_header,
             m.disposition_notification_to,
             (SELECT group_concat(label_id, char(31)) FROM thread_labels
              WHERE account_id = q.account_id AND thread_id = m.thread_id) AS label_ids,
             (SELECT COUNT(*) FROM attachments
              WHERE account_id = q.account_id AND message_id = q.message_id) AS attachment_count
      FROM worker_postprocess_queue q
      LEFT JOIN messages m ON m.account_id = q.account_id AND m.id = q.message_id
      ORDER BY q.created_at, q.account_id, q.message_id
      LIMIT 50
    `);
    const aiAccounts = new Set<string>();
    const accounts = new Map<string, string | null>();
    let changed = false;
    for (const row of rows) {
      if (!row.thread_id) {
        await db.execute("DELETE FROM worker_postprocess_queue WHERE account_id = $1 AND message_id = $2", [row.account_id, row.message_id]);
        continue;
      }
      const labels = row.label_ids?.split(String.fromCharCode(31)) ?? [];
      const parsed: ParsedMessage = {
        id: row.message_id,
        threadId: row.thread_id,
        fromAddress: row.from_address,
        fromName: row.from_name,
        toAddresses: row.to_addresses,
        ccAddresses: row.cc_addresses,
        bccAddresses: row.bcc_addresses,
        replyTo: row.reply_to,
        subject: row.subject,
        snippet: row.snippet ?? "",
        date: row.date ?? 0,
        isRead: row.is_read === 1,
        isStarred: row.is_starred === 1,
        bodyHtml: row.body_html,
        bodyText: row.body_text,
        rawSize: row.raw_size ?? 0,
        internalDate: row.internal_date ?? row.date ?? 0,
        labelIds: labels,
        hasAttachments: row.attachment_count > 0,
        attachments: [],
        listUnsubscribe: row.list_unsubscribe,
        listUnsubscribePost: row.list_unsubscribe_post,
        authResults: row.auth_results,
        messageIdHeader: row.message_id_header,
        inReplyToHeader: row.in_reply_to_header,
        referencesHeader: row.references_header,
        dispositionNotificationTo: row.disposition_notification_to,
        mdnReport: null,
      };
      accounts.set(row.account_id, row.provider);
      let failure: unknown;
      // Each step stands alone: one that fails must not cost the others
      const step = async (run: () => Promise<unknown>) => {
        try {
          await run();
        } catch (error) {
          failure = error;
          console.error("Could not finish worker mail rules:", error);
        }
      };
      await step(async () => {
        const currentCategory = await getThreadCategoryWithManual(row.account_id, parsed.threadId);
        if (currentCategory?.isManual) return;
        const category = categorizeByRules({
          labelIds: labels,
          fromAddress: row.from_address,
          listUnsubscribe: row.list_unsubscribe,
        });
        await setThreadCategory(row.account_id, parsed.threadId, category, false);
        if (await archiveOrHold(row, parsed.threadId, category, labels)) changed = true;
      });
      await step(() => applyFiltersToMessages(row.account_id, [parsed]));
      await step(() => applySmartLabelsToMessages(row.account_id, [parsed]));

      const key = `${row.account_id}/${row.message_id}`;
      if (failure !== undefined) {
        const count = (attempts.get(key) ?? 0) + 1;
        attempts.set(key, count);
        // Keep the item for a later drain
        if (count < MAX_ATTEMPTS) continue;
        reportError("Could not apply mail rules", failure);
      }
      await step(() => db.execute("DELETE FROM worker_postprocess_queue WHERE account_id = $1 AND message_id = $2", [row.account_id, row.message_id]));
      attempts.delete(key);
      aiAccounts.add(row.account_id);
      changed = true;
    }

    // New mail in an account sets off the joining below. Once per start every
    // account gets it, or splits an update can now join would wait for that mail.
    const receiptAccounts = new Set(accounts.keys());
    if (!linkedAtStart) {
      const gmail = await db.select<{ id: string }[]>(
        "SELECT id FROM accounts WHERE provider = 'gmail_api' AND is_active = 1",
      );
      for (const { id } of gmail) accounts.set(id, "gmail_api");
      linkedAtStart = true;
    }
    for (const [accountId, provider] of accounts) {
      if (provider === "gmail_api") {
        try {
          const linked = await linkSplitThreads(accountId)
            + await linkThreadsBySubject(accountId) + await linkGroupMail(accountId);
          if (linked > 0) changed = true;
        } catch (error) {
          reportError("Could not link split conversations", error);
        }
      }
      if (!receiptAccounts.has(accountId)) continue;
      try {
        if (await backfillStoredReadReceipts(accountId) > 0) changed = true;
      } catch (error) {
        reportError("Could not process read receipts", error);
      }
    }
    try {
      if (await archiveMutedThreads()) changed = true;
    } catch (error) {
      reportError("Could not archive muted conversations", error);
    }
    if (changed) window.dispatchEvent(new Event("sndmail-sync-done"));
    for (const accountId of aiAccounts) void categorizeNewThreads(accountId);
  } catch (error) {
    // The table is absent while a newly installed helper starts. A later poll
    // or app startup will retry without waking the app in the background.
    console.debug("Worker mail rules are not ready:", error);
  } finally {
    draining = false;
  }
}
