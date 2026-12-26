import { collectOwnAddresses } from "@/services/accounts/ownAddresses";
import { isSentByMe } from "@/services/accounts/sentByMe";
import { getAllMessagesWithPeople } from "@/services/db/messages";
import { getSetting, setSetting } from "@/services/db/settings";
import { searchMessages } from "@/services/db/search";
import { getSmartFolderById } from "@/services/db/smartFolders";
import {
  getMessageIdsByTrash,
  getMessagesFromSender,
  getNewestMessage,
  type SenderMessage,
} from "@/services/db/trashedMessages";
import {
  leaveList,
  permanentDeleteThread,
  runBulkAction,
  trashThread,
  type BulkTarget,
} from "@/services/emailActions";
import { deleteDraftsForThread } from "@/services/gmail/draftDeletion";
import { folderName, folderScope } from "@/services/search/folderScope";
import { parseSearchQuery } from "@/services/search/searchParser";
import { getActiveLabel, navigateToPeople, openPeople } from "@/router/navigate";
import { mailAccounts, useAccountStore } from "@/stores/accountStore";
import { DELETE_SCOPE_SETTING, useDeleteScopeStore, type DeleteScope } from "@/stores/deleteScopeStore";
import { useLabelStore } from "@/stores/labelStore";
import { useThreadStore } from "@/stores/threadStore";
import { notify, reportError } from "@/stores/toastStore";
import { confirmDelete, confirmDeleteFromSender, confirmDeletePerson } from "@/utils/confirmDelete";
import { DELETE_NOTE, DISCARD_NOTE, TRASH_NOTE } from "@/utils/rowNote";
import { messageInPeopleScope, peopleEntryLabel, type PeopleScope } from "@/utils/peopleScope";
import { undoable } from "@/services/undo";
import { useUndoStore } from "@/stores/undoStore";

/*
 * The one place that decides what a delete takes. Every list, menu, button and
 * shortcut goes through here, so they cannot disagree:
 *
 * 1. One email deleted takes that email only.
 * 2. In a list filtered by sender, a delete takes that sender's emails only.
 * 3. In an ordinary list a delete takes the newest email, the one the row
 *    shows. With ⌥ held it takes the whole conversation. The user is asked
 *    which one a normal delete means until they have it remembered.
 * 4. A person deleted from their people thread goes everywhere, not only in one
 *    folder, because that is what the thread shows. What the user wrote stays;
 *    with ⌥ held a dialog offers to take it too.
 * 5. Inside Trash a delete is permanent and takes only what is in Trash.
 */

const key = (accountId: string, id: string) => `${accountId}\n${id}`;

/** The smart folder a sidebar label stands for, if it is one. */
async function openSmartFolder(label: string) {
  if (!label.startsWith("smart-folder:")) return null;
  return getSmartFolderById(label.slice("smart-folder:".length));
}

/** The sender the list on screen is filtered by, if any. */
async function listedSender(): Promise<string | undefined> {
  const { searchThreadIds, searchQuery } = useThreadStore.getState();
  if (searchThreadIds !== null) return parseSearchQuery(searchQuery).from;
  const folder = await openSmartFolder(getActiveLabel());
  return folder ? parseSearchQuery(folder.query).from : undefined;
}

function groupByThread(messages: SenderMessage[]): Map<string, BulkTarget & { ids: string[] }> {
  const groups = new Map<string, BulkTarget & { ids: string[] }>();
  for (const m of messages) {
    const k = key(m.account_id, m.thread_id);
    const group = groups.get(k);
    if (group) group.ids.push(m.id);
    else groups.set(k, { accountId: m.account_id, threadId: m.thread_id, ids: [m.id] });
  }
  return groups;
}

/** The lists and the open conversation both redraw on this. */
function announce() {
  window.dispatchEvent(new Event("sndmail-messages-deleted"));
  window.dispatchEvent(new Event("sndmail-sync-done"));
}

/** How long the emptied result list stays up before the folder comes back. */
export const EMPTIED_SEARCH_MS = 1200;

/**
 * Once a delete has taken every hit of a sender search, show the empty list
 * for a moment and then go back to the folder. Hits that stay, for example
 * because the server refused them, keep the search open.
 */
function leaveEmptiedSearch() {
  const { searchQuery, searchThreadIds } = useThreadStore.getState();
  if (searchThreadIds === null || !parseSearchQuery(searchQuery).from) return;
  let hold: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    const now = useThreadStore.getState();
    if (now.searchThreadIds === null || now.searchQuery !== searchQuery) return stop();
    if (now.searchThreadIds.size > 0) {
      clearTimeout(hold);
      hold = undefined;
    } else if (hold === undefined) {
      hold = setTimeout(() => {
        stop();
        useThreadStore.getState().clearSearch();
      }, EMPTIED_SEARCH_MS);
    }
  };
  const unsubscribe = useThreadStore.subscribe(check);
  // The search runs again right after a delete; later changes are not ours
  const giveUp = setTimeout(() => { if (hold === undefined) stop(); }, 5000);
  const stop = () => {
    unsubscribe();
    clearTimeout(hold);
    clearTimeout(giveUp);
  };
  check();
}

/** Trash the named messages of each group, or delete them for good. */
async function sweep(groups: (BulkTarget & { ids: string[] })[], permanent: boolean) {
  // One row deleted by hand moves on to the next; a sweep fades out together
  const note = permanent ? DELETE_NOTE : TRASH_NOTE;
  const undo = undoable(note, groups.reduce((sum, g) => sum + g.ids.length, 0), "email");
  if (groups.length === 1) leaveList(groups[0]!.threadId, note);
  await runBulkAction(
    groups,
    ({ accountId, threadId, ids }) =>
      (permanent ? permanentDeleteThread : trashThread)(accountId, threadId, ids, undo),
    { removes: groups.length > 1 ? note : undefined },
  );
  announce();
  leaveEmptiedSearch();
}

/** What a normal delete takes here; null when the user backs out. */
async function normalScope(
  newest: { sender: string | null; emails: number }[],
): Promise<{ scope: DeleteScope; asked: boolean } | null> {
  // With one email each, both answers are the same
  if (newest.every((m) => m.emails <= 1)) return { scope: "conversation", asked: false };
  const saved = await getSetting(DELETE_SCOPE_SETTING);
  if (saved === "newest" || saved === "conversation") return { scope: saved, asked: false };
  const answer = await useDeleteScopeStore.getState().ask({
    conversations: newest.length,
    emails: newest.reduce((sum, m) => sum + m.emails, 0),
    sender: newest.length === 1 ? newest[0]!.sender : null,
  });
  if (!answer) return null;
  if (answer.remember) await setSetting(DELETE_SCOPE_SETTING, answer.scope);
  return { scope: answer.scope, asked: true };
}

/**
 * Delete the rows the user picked in the list on screen. `whole` is a delete
 * with ⌥ held: the entire conversation, whatever the remembered choice.
 */
export async function deleteConversations(
  targets: BulkTarget[],
  { whole = false } = {},
): Promise<void> {
  if (targets.length === 0) return;
  const label = getActiveLabel();
  const permanent = label === "trash";
  const sender = await listedSender();

  if (sender) {
    const picked = new Set(targets.map((t) => key(t.accountId, t.threadId)));
    const { searchThreadIds, searchMatches } = useThreadStore.getState();
    const accountIds = [...new Set(targets.map((t) => t.accountId))];
    // A search can narrow further than the sender; then so does the delete. Its
    // hits also cover threads merged into the row, which carry another id.
    const hits = searchThreadIds === null
      ? null
      : new Set(targets.flatMap((t) => [...(searchMatches.get(t.threadId)?.messageIds ?? [])]));
    const messages = (await getMessagesFromSender(accountIds, sender, { inTrash: permanent }))
      .filter((m) => hits ? hits.has(m.id) : picked.has(key(m.account_id, m.thread_id)));
    if (messages.length === 0) {
      notify("info", `Nothing from ${sender} to delete here`);
      return;
    }
    if (!(await confirmDelete(messages.length, permanent, "email"))) return;
    useThreadStore.getState().clearMultiSelect();
    await sweep([...groupByThread(messages).values()], permanent);
    return;
  }

  let confirmed = false;
  if (!whole && !permanent && label !== "drafts") {
    const accountIds = [...new Set(targets.map((t) => t.accountId))];
    // The user's own replies are only up for deleting where they are listed
    const own = label === "sent"
      ? []
      : await collectOwnAddresses(useAccountStore.getState().accounts, accountIds);
    const newest = (await Promise.all(targets.map(async (t) => {
      const message = await getNewestMessage(t.accountId, t.threadId, own);
      return message && { ...t, ...message };
    }))).filter((m) => m !== null);
    const choice = await normalScope(newest);
    if (!choice) return;
    confirmed = choice.asked;
    if (choice.scope === "newest") {
      if (!confirmed && !(await confirmDelete(newest.length, false, "email"))) return;
      useThreadStore.getState().clearMultiSelect();
      const undo = undoable(TRASH_NOTE, newest.length, "email");
      await runBulkAction(newest, (m) =>
        trashThread(m.accountId, m.threadId, [m.id], undo));
      announce();
      return;
    }
  }

  if (!confirmed && !(await confirmDelete(targets.length, permanent))) return;
  const note = label === "drafts" ? DISCARD_NOTE : permanent ? DELETE_NOTE : TRASH_NOTE;
  useThreadStore.getState().clearMultiSelect();
  const undo = undoable(note, targets.length, label === "drafts" ? "draft" : undefined);
  await runBulkAction(
    targets,
    async ({ accountId, threadId }) => {
      if (label === "drafts") {
        leaveList(threadId, DISCARD_NOTE);
        useUndoStore.getState().hide({ threadId });
        const show = async () => useUndoStore.getState().unhide({ threadId });
        await undo.add({
          accountId,
          threadId,
          restore: show,
          commit: async () => {
            try {
              await deleteDraftsForThread(accountId, threadId);
            } catch (err) {
              reportError("Could not delete the draft", err);
            }
            await show();
            announce();
          },
        });
        return;
      }
      // A search opened from Trash can list mail that is not in it. That mail
      // goes to Trash first, like anywhere else.
      const forGood = permanent && (await getMessageIdsByTrash(accountId, threadId)).trashed.length > 0;
      await (forGood ? permanentDeleteThread : trashThread)(accountId, threadId, [], undo);
    },
    { removes: targets.length > 1 ? note : undefined },
  );
}

/** Delete one email and nothing else of its conversation. */
export async function deleteOneMessage(
  accountId: string,
  threadId: string,
  messageId: string,
): Promise<void> {
  try {
    const { trashed } = await getMessageIdsByTrash(accountId, threadId);
    const permanent = trashed.includes(messageId);
    if (permanent && !(await confirmDelete(1, true, "email"))) return;
    const undo = undoable(permanent ? DELETE_NOTE : TRASH_NOTE, 1, "email");
    await (permanent ? permanentDeleteThread : trashThread)(accountId, threadId, [messageId], undo);
  } catch (err) {
    reportError("Could not delete the email", err);
  }
  announce();
}

/**
 * Move everything one address wrote in the folder on screen to Trash; in Trash
 * itself, delete it for good. Takes what the sender search shows there, except
 * that mail the user sent from that address is only taken in Sent and Trash.
 * Works on messages, never on conversations: mail to the address and other
 * people's replies are not touched.
 */
export async function deleteAllFromSender(sender: string, accountIds: string[]): Promise<void> {
  try {
    const label = getActiveLabel();
    const permanent = label === "trash";
    const smartFolder = await openSmartFolder(label);
    const folder = folderName(label, useLabelStore.getState().labels, smartFolder);
    const own = new Set(await collectOwnAddresses(useAccountStore.getState().accounts, accountIds));
    const takesSent = label === "sent" || label === "trash";
    const inFolder = new Set(
      (await searchMessages(`from:${sender}`, undefined, -1, { accountIds, ...folderScope(label, smartFolder) }))
        // The inbox query has already left out what the user sent
        .filter((hit) => takesSent || label === "inbox" || !isSentByMe(hit, own))
        .map((hit) => key(hit.account_id, hit.message_id)),
    );
    const messages = (await getMessagesFromSender(accountIds, sender, { inTrash: permanent }))
      .filter((m) => inFolder.has(key(m.account_id, m.id)));
    if (messages.length === 0) {
      notify("info", `No emails from ${sender} in ${folder}`);
      return;
    }
    const isOwn = takesSent && own.has(sender.trim().toLowerCase());
    if (!(await confirmDeleteFromSender(sender, messages.length, folder, permanent, isOwn))) return;
    await sweep([...groupByThread(messages).values()], permanent);
  } catch (err) {
    reportError(`Could not delete the emails from ${sender}`, err);
  }
}

/**
 * Delete everyone in a people thread: every email they sent, in all folders
 * and mailboxes, as the thread shows it. What the user wrote to them stays,
 * unless they held ⌥ (`offerReplies`) and then chose to take it along.
 */
export async function deletePeople(scope: PeopleScope, { offerReplies = false } = {}): Promise<void> {
  const person = scope.map(peopleEntryLabel).join(" and ");
  try {
    const { accounts } = useAccountStore.getState();
    const accountIds = mailAccounts(accounts).filter((a) => a.isActive).map((a) => a.id);
    const own = new Set(await collectOwnAddresses(accounts, accountIds));
    const all = (await getAllMessagesWithPeople(accountIds, scope, [...own]))
      .filter((m) => messageInPeopleScope(m, scope, own));
    const theirs = all.filter((m) => !isSentByMe(m, own));
    // Written to them. When they share an address with the user, mail from it to
    // others is in the thread too, and is no reply.
    const replies = all.filter((m) => isSentByMe(m, own) && !m.maybe_draft
      && messageInPeopleScope({ ...m, from_address: null, sent_by_me: 1 }, scope, own));

    let messages = theirs;
    if (offerReplies && replies.length > 0) {
      const answer = await useDeleteScopeStore.getState()
        .askPerson({ person, theirs: theirs.length, replies: replies.length });
      if (!answer) return;
      if (answer === "withReplies") messages = [...theirs, ...replies];
    } else if (theirs.length === 0) {
      notify("info", replies.length > 0
        ? `Only your own emails to ${person} are left. ⌥-click Delete to take them too.`
        : `No emails from ${person}`);
      return;
    } else if (!(await confirmDeletePerson(person, theirs.length, replies.length))) return;

    await sweep([...groupByThread(messages).values()], false);
    // Leave the emptied thread up for a moment, like an emptied sender search
    setTimeout(() => {
      if (openPeople().join() === scope.join()) navigateToPeople([]);
    }, EMPTIED_SEARCH_MS);
  } catch (err) {
    reportError(`Could not delete the emails from ${person}`, err);
  }
}
