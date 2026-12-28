import { getEmailProvider } from "../email/providerFactory";
import { findSpecialFolder } from "../imap/messageHelper";
import { getDb } from "../db/connection";
import { deleteThread as deleteThreadFromDb } from "../db/threads";
import { getGmailClient } from "./tokenManager";

/**
 * Delete all drafts of a thread on the server, then remove the thread locally.
 *
 * Gmail goes through the Drafts API, which removes them for good: trashing the
 * thread would leave the DRAFT label intact. IMAP deletes the messages that lie
 * in the Drafts folder.
 */
export async function deleteDraftsForThread(
  accountId: string,
  threadId: string,
): Promise<void> {
  const provider = await getEmailProvider(accountId);
  if (provider.type === "imap") {
    const folder = (await findSpecialFolder(accountId, "\\Drafts")) ?? "Drafts";
    const db = await getDb();
    const rows = await db.select<{ id: string; imap_folder: string | null }[]>(
      "SELECT id, imap_folder FROM messages WHERE account_id = $1 AND thread_id = $2",
      [accountId, threadId],
    );
    const drafts = rows.filter((row) => row.imap_folder === folder);
    for (const draft of drafts) await provider.deleteDraft(draft.id);
    // The mail a draft answers stays
    if (drafts.length === rows.length) await deleteThreadFromDb(accountId, threadId);
    return;
  }

  const client = await getGmailClient(accountId);
  const drafts = await client.listDrafts();
  for (const draft of drafts.filter((d) => d.message.threadId === threadId)) {
    await client.deleteDraft(draft.id);
  }
  await deleteThreadFromDb(accountId, threadId);
}
