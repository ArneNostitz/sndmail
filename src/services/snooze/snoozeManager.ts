import { getDb } from "../db/connection";
import { getThreadLabelIds } from "../db/threads";
import { endSnooze, executeEmailAction, type ActionResult } from "../emailActions";
import { getCurrentUnixTimestamp } from "@/utils/timestamp";
import { createBackgroundChecker } from "../backgroundCheckers";

/**
 * Bring back the threads whose snooze time has passed, and repair the SNOOZED
 * label: sync rewrites a thread's labels from the server, which has no such
 * label.
 */
async function checkSnoozedThreads(): Promise<void> {
  const db = await getDb();
  await db.execute(
    "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) SELECT account_id, id, 'SNOOZED' FROM threads WHERE is_snoozed = 1",
  );
  await db.execute(
    "DELETE FROM thread_labels WHERE label_id = 'SNOOZED' AND NOT EXISTS (SELECT 1 FROM threads t WHERE t.account_id = thread_labels.account_id AND t.id = thread_labels.thread_id AND t.is_snoozed = 1)",
  );

  const due = await db.select<{ id: string; account_id: string }[]>(
    "SELECT id, account_id FROM threads WHERE is_snoozed = 1 AND snooze_until <= $1",
    [getCurrentUnixTimestamp()],
  );
  if (due.length === 0) return;

  for (const thread of due) {
    const labels = await getThreadLabelIds(thread.account_id, thread.id);
    // Binned since it was snoozed: it must not come back to the inbox
    if (labels.includes("TRASH") || labels.includes("SPAM")) {
      await endSnooze(thread.account_id, thread.id);
    } else {
      await executeEmailAction(thread.account_id, { type: "unsnooze", threadId: thread.id });
    }
  }

  // Notify the UI to refresh
  window.dispatchEvent(new Event("sndmail-sync-done"));
}

/**
 * Snooze a thread until `snoozeUntil` (unix seconds). Gmail takes it out of the
 * server's inbox too; a refusal is reported and the thread put back.
 */
export function snoozeThread(
  accountId: string,
  threadId: string,
  snoozeUntil: number,
): Promise<ActionResult> {
  return executeEmailAction(accountId, { type: "snooze", threadId, until: snoozeUntil });
}

const snoozeChecker = createBackgroundChecker("Snooze", checkSnoozedThreads);
export const startSnoozeChecker = snoozeChecker.start;
export const stopSnoozeChecker = snoozeChecker.stop;
