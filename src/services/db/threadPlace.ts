import { getDb } from "./connection";
import { getThreadLabelIds } from "./threads";
import { binMessages, clearBinnedMessages } from "./trashedMessages";

/**
 * Remember where a conversation is — its labels, its binned messages, its
 * snooze — and return how to put it back there.
 */
export async function rememberPlace(
  accountId: string,
  threadId: string,
): Promise<() => Promise<void>> {
  const db = await getDb();
  const labels = await getThreadLabelIds(accountId, threadId);
  const binnedNow = async () => (await db.select<{ id: string }[]>(
    `SELECT t.message_id AS id FROM trashed_messages t
     JOIN messages m ON m.account_id = t.account_id AND m.id = t.message_id
     WHERE m.account_id = $1 AND m.thread_id = $2 ORDER BY t.message_id`,
    [accountId, threadId],
  )).map((r) => r.id);
  const binned = await binnedNow();
  const [thread] = await db.select<{ is_snoozed: number; snooze_until: number | null; is_read: number; is_starred: number }[]>(
    "SELECT is_snoozed, snooze_until, is_read, is_starred FROM threads WHERE account_id = $1 AND id = $2",
    [accountId, threadId],
  );

  return async () => {
    const now = await getThreadLabelIds(accountId, threadId);
    // A star set in the meantime has already reached the server
    for (const labelId of now.filter((l) => l !== "STARRED" && !labels.includes(l))) {
      await db.execute(
        "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = $3",
        [accountId, threadId, labelId],
      );
    }
    for (const labelId of labels.filter((l) => l !== "STARRED" && !now.includes(l))) {
      await db.execute(
        "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, $3)",
        [accountId, threadId, labelId],
      );
    }
    if ((await binnedNow()).join() !== binned.join()) {
      await clearBinnedMessages(accountId, threadId);
      // Also works the row's summary out anew, from messages that do not carry
      // a read or star change made here
      await binMessages(accountId, threadId, binned);
      if (thread) {
        await db.execute(
          "UPDATE threads SET is_read = $1, is_starred = $2 WHERE account_id = $3 AND id = $4",
          [thread.is_read, thread.is_starred, accountId, threadId],
        );
      }
    }
    if (thread) {
      await db.execute(
        "UPDATE threads SET is_snoozed = $1, snooze_until = $2 WHERE account_id = $3 AND id = $4",
        [thread.is_snoozed, thread.snooze_until, accountId, threadId],
      );
    }
  };
}
