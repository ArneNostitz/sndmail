import { IN_SENT } from "@/services/accounts/sentByMe";
import { useUIStore } from "@/stores/uiStore";
import { useThreadStore } from "@/stores/threadStore";
import { findThread } from "@/stores/threadLookup";
import { getEmailProvider } from "@/services/email/providerFactory";
import {
  claimOperation,
  deleteOperation,
  enqueuePendingOperation,
  finishOperation,
  incrementRetry,
  takeOperation,
} from "@/services/db/pendingOperations";
import {
  binMessages,
  clearBinnedMessages,
  deleteMessagesFromDb,
  getBinnedMessageIds,
  getMessageIdsByTrash,
} from "@/services/db/trashedMessages";
import { rememberPlace } from "@/services/db/threadPlace";
import { UNDO_MS, commitWaiting, type UndoGroup } from "@/services/undo";
import { useUndoStore } from "@/stores/undoStore";
import { inPool } from "@/utils/pool";
import { classifyError } from "@/utils/networkErrors";
import { reportError } from "@/stores/toastStore";
import { getDb } from "@/services/db/connection";
import { upsertMessage } from "@/services/db/messages";
import { upsertThread, setThreadLabels, getThreadLabelIds, getOtherParts } from "@/services/db/threads";
import {
  ARCHIVE_NOTE,
  DELETE_NOTE,
  SNOOZE_NOTE,
  SPAM_NOTE,
  TRASH_NOTE,
  moveNote,
  trashSomeNote,
  type RowNote,
} from "@/utils/rowNote";
import { useLabelStore } from "@/stores/labelStore";
import { navigateToThread, getActiveLabel, getSelectedThreadId } from "@/router/navigate";

// ---------------------------------------------------------------------------
// Action types
// ---------------------------------------------------------------------------

export type EmailAction =
  | { type: "archive"; threadId: string; messageIds: string[] }
  | { type: "trash"; threadId: string; messageIds: string[] }
  | { type: "permanentDelete"; threadId: string; messageIds: string[] }
  | {
      type: "markRead";
      threadId: string;
      messageIds: string[];
      read: boolean;
    }
  | {
      type: "star";
      threadId: string;
      messageIds: string[];
      starred: boolean;
    }
  | {
      type: "spam";
      threadId: string;
      messageIds: string[];
      isSpam: boolean;
    }
  | {
      type: "moveToFolder";
      threadId: string;
      messageIds: string[];
      folderPath: string;
    }
  | { type: "addLabel"; threadId: string; labelId: string }
  | { type: "removeLabel"; threadId: string; labelId: string }
  | { type: "snooze"; threadId: string; until: number }
  | { type: "unsnooze"; threadId: string }
  | {
      type: "sendMessage";
      rawBase64Url: string;
      threadId?: string;
    }
  | {
      type: "createDraft";
      rawBase64Url: string;
      threadId?: string;
    }
  | {
      type: "updateDraft";
      draftId: string;
      rawBase64Url: string;
      threadId?: string;
    }
  | { type: "deleteDraft"; draftId: string };

// ---------------------------------------------------------------------------
// Result type
// ---------------------------------------------------------------------------

export interface ActionResult {
  success: boolean;
  queued?: boolean;
  error?: string;
  data?: unknown;
}

// ---------------------------------------------------------------------------
// Optimistic UI helpers
// ---------------------------------------------------------------------------

function getNextThreadId(currentId: string): string | null {
  // Only auto-advance if the removed thread is the one being viewed
  const selectedId = getSelectedThreadId();
  if (selectedId !== currentId) return null;
  // The rows on screen, not the mailbox page: in a search or a filtered list
  // the neighbour there is a mail the user cannot see
  const { visibleThreadIds, removingThreadIds } = useThreadStore.getState();
  const idx = visibleThreadIds.indexOf(currentId);
  if (idx === -1) return null;
  // Prefer next thread, fall back to previous; a row on its way out is neither
  const stays = (id: string) => !removingThreadIds?.has(id);
  return visibleThreadIds.slice(idx + 1).find(stays)
    ?? visibleThreadIds.slice(0, idx).reverse().find(stays)
    ?? null;
}

/** What the row says while the action takes it out of the list. */
function noteFor(action: EmailAction): RowNote | undefined {
  switch (action.type) {
    case "archive":
      return ARCHIVE_NOTE;
    case "trash":
      return TRASH_NOTE;
    case "permanentDelete":
      return DELETE_NOTE;
    case "spam":
      return action.isSpam ? SPAM_NOTE : moveNote("INBOX");
    case "moveToFolder":
      return moveNote(action.folderPath, useLabelStore.getState().labels);
    case "snooze":
      return SNOOZE_NOTE;
    default:
      return undefined;
  }
}

/** Fade a row out of the list and open its neighbour if it was the open one. */
export function leaveList(threadId: string, note?: RowNote): void {
  const nextId = getNextThreadId(threadId);
  useThreadStore.getState().beginThreadRemoval(threadId, note);
  if (nextId) navigateToThread(nextId);
}

function applyOptimisticUpdate(action: EmailAction): void {
  const store = useThreadStore.getState();
  switch (action.type) {
    case "archive":
    case "trash":
    case "permanentDelete":
    case "moveToFolder":
    case "snooze":
      leaveList(action.threadId, noteFor(action));
      break;
    case "spam": {
      // Reporting spam always leaves the current list. Restoring it only
      // leaves the Spam folder; from search or an already-stale Inbox view it
      // should remain visible and simply lose its spam state.
      if (action.isSpam || getActiveLabel() === "spam") {
        leaveList(action.threadId, noteFor(action));
      } else {
        const current = findThread(store, action.threadId);
        if (current) {
          store.updateThread(action.threadId, {
            labelIds: [
              ...new Set([
                ...current.labelIds.filter((labelId) => labelId !== "SPAM"),
                "INBOX",
              ]),
            ],
          });
        }
      }
      break;
    }
    case "markRead":
      store.updateThread(action.threadId, { isRead: action.read });
      break;
    case "star":
      store.updateThread(action.threadId, { isStarred: action.starred });
      break;
    case "addLabel":
      setThreadLabel(action.threadId, action.labelId, true);
      break;
    case "removeLabel":
      setThreadLabel(action.threadId, action.labelId, false);
      break;
    case "unsnooze":
    case "sendMessage":
    case "createDraft":
    case "updateDraft":
    case "deleteDraft":
      // No universal optimistic update for these
      break;
  }
}

function setThreadLabel(threadId: string, labelId: string, on: boolean): void {
  const store = useThreadStore.getState();
  const current = store.threadMap.get(threadId) ?? store.cachedThreads.get(threadId);
  if (!current || current.labelIds.includes(labelId) === on) return;
  store.updateThread(threadId, {
    labelIds: on ? [...current.labelIds, labelId] : current.labelIds.filter((id) => id !== labelId),
  });
}

function revertOptimisticUpdate(action: EmailAction): void {
  const store = useThreadStore.getState();
  switch (action.type) {
    case "markRead":
      store.updateThread(action.threadId, { isRead: !action.read });
      break;
    case "star":
      store.updateThread(action.threadId, { isStarred: !action.starred });
      break;
    case "addLabel":
      setThreadLabel(action.threadId, action.labelId, false);
      break;
    case "removeLabel":
      setThreadLabel(action.threadId, action.labelId, true);
      break;
    // For removes (archive/trash/spam/move), we can't easily restore the thread
    // to the list from here. The next sync will fix it.
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Local DB updates (so offline reads reflect changes)
// ---------------------------------------------------------------------------

/** A snooze is over: the label first, so an interrupted run is picked up again. */
export async function endSnooze(accountId: string, threadId: string): Promise<void> {
  const db = await getDb();
  await db.execute(
    "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'SNOOZED'",
    [accountId, threadId],
  );
  await db.execute(
    "UPDATE threads SET is_snoozed = 0, snooze_until = NULL WHERE account_id = $1 AND id = $2",
    [accountId, threadId],
  );
}

/** A queued snooze or unsnooze that a newer one overrules must not replay. */
async function dropQueued(accountId: string, threadId: string, type: "snooze" | "unsnooze"): Promise<void> {
  const db = await getDb();
  await db.execute(
    "DELETE FROM pending_operations WHERE account_id = $1 AND resource_id = $2 AND operation_type = $3 AND status = 'pending'",
    [accountId, threadId, type],
  );
}

interface ThreadState {
  is_read: number;
  is_starred: number;
  is_snoozed: number;
  snooze_until: number | null;
}

async function readThreadState(accountId: string, threadId: string) {
  const db = await getDb();
  const [row] = await db.select<ThreadState[]>(
    "SELECT is_read, is_starred, is_snoozed, snooze_until FROM threads WHERE account_id = $1 AND id = $2",
    [accountId, threadId],
  );
  return { row, labels: await getThreadLabelIds(accountId, threadId) };
}

/**
 * Apply an action locally and return how to take back exactly what it changed,
 * for when the server refuses it.
 */
async function applyReversibly(
  accountId: string,
  action: EmailAction,
  partial: boolean,
): Promise<(() => Promise<void>) | undefined> {
  // A permanent delete cannot be taken back, so it waits for the server. A
  // failed unsnooze stays in the local inbox: restoring a due snooze would
  // only retry it every minute.
  if (!("threadId" in action) || !action.threadId) return undefined;
  if (action.type === "permanentDelete") return undefined;
  if (action.type === "unsnooze" || action.type === "sendMessage" || action.type === "createDraft" || action.type === "updateDraft") {
    await applyLocalDbUpdate(accountId, action);
    return undefined;
  }
  const threadId = action.threadId;
  const before = await readThreadState(accountId, threadId);
  const binned = action.type === "trash" ? await getBinnedMessageIds(accountId, threadId) : [];
  await applyLocalDbUpdate(accountId, action, partial);
  const after = await readThreadState(accountId, threadId);

  return async () => {
    const db = await getDb();
    if (action.type === "trash") {
      await clearBinnedMessages(accountId, threadId);
      await binMessages(accountId, threadId, binned);
    }
    for (const column of ["is_read", "is_starred", "is_snoozed", "snooze_until"] as const) {
      if (before.row && after.row && before.row[column] !== after.row[column]) {
        await db.execute(
          `UPDATE threads SET ${column} = $1 WHERE account_id = $2 AND id = $3`,
          [before.row[column], accountId, threadId],
        );
      }
    }
    for (const labelId of after.labels.filter((l) => !before.labels.includes(l))) {
      await db.execute(
        "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = $3",
        [accountId, threadId, labelId],
      );
    }
    for (const labelId of before.labels.filter((l) => !after.labels.includes(l))) {
      await db.execute(
        "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, $3)",
        [accountId, threadId, labelId],
      );
    }
  };
}

async function applyLocalDbUpdate(
  accountId: string,
  action: EmailAction,
  partial = false,
): Promise<void> {
  const db = await getDb();
  switch (action.type) {
    case "markRead":
      await db.execute(
        "UPDATE threads SET is_read = $1 WHERE account_id = $2 AND id = $3",
        [action.read ? 1 : 0, accountId, action.threadId],
      );
      break;
    case "star":
      await db.execute(
        "UPDATE threads SET is_starred = $1 WHERE account_id = $2 AND id = $3",
        [action.starred ? 1 : 0, accountId, action.threadId],
      );
      if (action.starred) {
        await db.execute(
          "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'STARRED')",
          [accountId, action.threadId],
        );
      } else {
        await db.execute(
          "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'STARRED'",
          [accountId, action.threadId],
        );
      }
      break;
    case "archive":
      await db.execute(
        "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'INBOX'",
        [accountId, action.threadId],
      );
      break;
    case "trash":
      if (partial) {
        await binMessages(accountId, action.threadId, action.messageIds);
        break;
      }
      await clearBinnedMessages(accountId, action.threadId);
      await db.execute(
        "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'INBOX'",
        [accountId, action.threadId],
      );
      await db.execute(
        "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'TRASH')",
        [accountId, action.threadId],
      );
      await endSnooze(accountId, action.threadId);
      break;
    case "permanentDelete":
      await deleteMessagesFromDb(accountId, action.threadId, action.messageIds);
      break;
    case "spam":
      if (action.isSpam) {
        await db.execute(
          "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'INBOX'",
          [accountId, action.threadId],
        );
        await db.execute(
          "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'SPAM')",
          [accountId, action.threadId],
        );
      } else {
        await db.execute(
          "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'SPAM'",
          [accountId, action.threadId],
        );
        await db.execute(
          "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'INBOX')",
          [accountId, action.threadId],
        );
      }
      await endSnooze(accountId, action.threadId);
      break;
    case "moveToFolder":
      await endSnooze(accountId, action.threadId);
      break;
    case "snooze":
      await dropQueued(accountId, action.threadId, "unsnooze");
      // Flag first: interrupted here, the checker still knows to bring it back
      await db.execute(
        "UPDATE threads SET is_snoozed = 1, snooze_until = $1 WHERE account_id = $2 AND id = $3",
        [action.until, accountId, action.threadId],
      );
      await db.execute(
        "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'SNOOZED')",
        [accountId, action.threadId],
      );
      await db.execute(
        "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'INBOX'",
        [accountId, action.threadId],
      );
      break;
    case "unsnooze":
      await dropQueued(accountId, action.threadId, "snooze");
      await db.execute(
        "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'INBOX')",
        [accountId, action.threadId],
      );
      await endSnooze(accountId, action.threadId);
      break;
    case "addLabel":
      await db.execute(
        "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, $3)",
        [accountId, action.threadId, action.labelId],
      );
      if (action.labelId === "INBOX") await endSnooze(accountId, action.threadId);
      break;
    case "removeLabel":
      await db.execute(
        "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = $3",
        [accountId, action.threadId, action.labelId],
      );
      if (action.labelId === "SNOOZED") await endSnooze(accountId, action.threadId);
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Core execution
// ---------------------------------------------------------------------------

function getResourceId(action: EmailAction): string {
  if ("threadId" in action && action.threadId) return action.threadId;
  if ("draftId" in action) return action.draftId;
  return crypto.randomUUID();
}

function actionToParams(action: EmailAction): Record<string, unknown> {
  // Strip the type field — it's stored separately as operation_type
  const { type: _, ...rest } = action;
  return rest;
}

async function executeViaProvider(
  accountId: string,
  action: EmailAction,
): Promise<unknown> {
  const provider = await getEmailProvider(accountId);
  switch (action.type) {
    case "archive":
      return provider.archive(action.threadId, action.messageIds);
    case "trash":
      return provider.trash(action.threadId, action.messageIds);
    case "permanentDelete":
      return provider.permanentDelete(action.threadId, action.messageIds);
    case "markRead":
      return provider.markRead(
        action.threadId,
        action.messageIds,
        action.read,
      );
    case "star":
      return provider.star(
        action.threadId,
        action.messageIds,
        action.starred,
      );
    case "spam":
      return provider.spam(
        action.threadId,
        action.messageIds,
        action.isSpam,
      );
    case "moveToFolder":
      return provider.moveToFolder(
        action.threadId,
        action.messageIds,
        action.folderPath,
      );
    case "addLabel":
      // SNOOZED exists only here; no server has such a label
      if (action.labelId === "SNOOZED") return;
      return provider.addLabel(action.threadId, action.labelId);
    case "removeLabel":
      if (action.labelId === "SNOOZED") return;
      return provider.removeLabel(action.threadId, action.labelId);
    // An IMAP move changes the UIDs and the worker drops the emptied thread,
    // snooze and all, so there is nothing to move back: IMAP snooze is local
    case "snooze":
      if (provider.type === "imap") return;
      return provider.archive(action.threadId, []);
    case "unsnooze":
      if (provider.type === "imap") return;
      return provider.addLabel(action.threadId, "INBOX");
    case "sendMessage":
      return provider.sendMessage(action.rawBase64Url, action.threadId);
    case "createDraft":
      return provider.createDraft(action.rawBase64Url, action.threadId);
    case "updateDraft":
      return provider.updateDraft(
        action.draftId,
        action.rawBase64Url,
        action.threadId,
      );
    case "deleteDraft":
      return provider.deleteDraft(action.draftId);
  }
}

/**
 * Fill in `messageIds` when the caller passed none.
 *
 * Every caller passes `[]` — a thread action is expressed per thread — and
 * the Gmail provider ignores the list, so nothing noticed that the IMAP
 * provider does its work *per message*: it groups the ids by folder and moves
 * those UIDs, and with no ids it moved nothing. The thread left the list, the
 * local DB agreed, and the mail sat untouched on the server. Resolved here,
 * before the queue sees the action, so an operation replayed later carries the
 * ids even after the thread's rows are gone.
 *
 * A permanent delete only ever names mail that is in Trash, so one binned
 * message cannot take the rest of its conversation with it.
 */
async function withMessageIds(
  accountId: string,
  action: EmailAction,
): Promise<EmailAction> {
  if (!("messageIds" in action) || action.messageIds.length > 0) return action;
  try {
    if (action.type === "permanentDelete" || action.type === "trash") {
      const { trashed, kept } = await getMessageIdsByTrash(accountId, action.threadId);
      return { ...action, messageIds: action.type === "trash" ? kept : trashed };
    }
    const db = await getDb();
    const rows = await db.select<{ id: string }[]>(
      "SELECT id FROM messages WHERE account_id = $1 AND thread_id = $2",
      [accountId, action.threadId],
    );
    return { ...action, messageIds: rows.map((r) => r.id) };
  } catch (err) {
    console.warn("Could not resolve message ids for action:", err);
    return action;
  }
}

/** Toast title for a refused action; null where the caller reports it itself. */
function failureTitle(action: EmailAction): string | null {
  switch (action.type) {
    case "archive":
      return "Could not archive the conversation";
    case "trash":
      return "Could not move the conversation to Trash";
    case "permanentDelete":
      return "Could not delete the conversation";
    case "markRead":
      return `Could not mark the conversation as ${action.read ? "read" : "unread"}`;
    case "star":
      return `Could not ${action.starred ? "star" : "unstar"} the conversation`;
    case "spam":
      // ThreadView uses the same words for "not spam", so the toasts collapse
      return action.isSpam
        ? "Could not mark the conversation as spam"
        : "Could not move conversation out of Spam";
    case "moveToFolder":
      return "Could not move the conversation";
    case "addLabel":
      return "Could not add the label";
    case "removeLabel":
      return "Could not remove the label";
    case "snooze":
      return "Could not snooze the conversation";
    case "unsnooze":
      return "Could not return the snoozed conversation to the inbox";
    case "sendMessage":
    case "createDraft":
    case "updateDraft":
    case "deleteDraft":
      return null;
  }
}

async function deleteLocally(accountId: string, action: EmailAction): Promise<void> {
  if (action.type !== "permanentDelete") return;
  try {
    await applyLocalDbUpdate(accountId, action);
  } catch (err) {
    console.warn("Local DB update failed:", err);
  }
}

/** Whether trashing these messages leaves something of the conversation. */
async function leavesMessages(accountId: string, action: EmailAction): Promise<boolean> {
  if (action.type !== "trash" || action.messageIds.length === 0) return false;
  const ids = new Set(action.messageIds);
  const { kept } = await getMessageIdsByTrash(accountId, action.threadId);
  return kept.some((id) => !ids.has(id));
}

export async function executeEmailAction(
  accountId: string,
  rawAction: EmailAction,
  /** Set when the user can take this back: the server is told a little later */
  undo?: UndoGroup,
): Promise<ActionResult> {
  if (!undo && changesPlace(rawAction)) await commitWaiting(accountId, rawAction.threadId);
  const action = await withMessageIds(accountId, rawAction);
  // Asked for whole, a conversation goes whole; only named messages can leave
  // something behind
  const partial = "messageIds" in rawAction && rawAction.messageIds.length > 0
    && await leavesMessages(accountId, action);

  // 1. Optimistic UI update (skip when the row is already leaving from a
  //    bulk action, so a large selection doesn't schedule redundant updates)
  const isRemoveAction =
    action.type === "archive" ||
    action.type === "trash" ||
    action.type === "permanentDelete" ||
    action.type === "moveToFolder" ||
    action.type === "snooze";
  const alreadyRemoving =
    isRemoveAction &&
    useThreadStore.getState().removingThreadIds?.has(action.threadId);
  if (!alreadyRemoving && !partial) {
    applyOptimisticUpdate(action);
  } else if (partial && !alreadyRemoving && action.type === "trash") {
    useThreadStore.getState().showRowNote(action.threadId, trashSomeNote(action.messageIds.length));
  }

  if (undo && changesPlace(action)) return holdForUndo(accountId, action, partial, undo);

  // On record before anything changes here, so that a sync running at the same
  // time does not write the old state back
  let operationId: string | undefined;
  if (useUIStore.getState().isOnline && changesThread(action)) {
    try {
      operationId = await enqueuePendingOperation(
        accountId, action.type, action.threadId, actionToParams(action),
        Math.ceil(Date.now() / 1000) + 60,
      );
    } catch (err) {
      console.warn("Could not record the action:", err);
    }
  }

  // 2. Local DB update
  let takeBack: (() => Promise<void>) | undefined;
  try {
    takeBack = await applyReversibly(accountId, action, partial);
  } catch (err) {
    console.warn("Local DB update failed:", err);
  }

  if (operationId && !(await claimOperation(operationId, true))) {
    return { success: true, queued: true };
  }
  return sendToServer(accountId, action, takeBack, operationId);
}

function changesThread(action: EmailAction): action is Extract<EmailAction, { threadId: string }> {
  return changesPlace(action) || action.type === "markRead" || action.type === "star";
}

type PlaceAction = Extract<EmailAction, {
  type: "archive" | "trash" | "permanentDelete" | "spam" | "moveToFolder" | "addLabel" | "removeLabel" | "snooze" | "unsnooze";
}>;

function changesPlace(action: EmailAction): action is PlaceAction {
  switch (action.type) {
    case "archive":
    case "trash":
    case "permanentDelete":
    case "spam":
    case "moveToFolder":
    case "addLabel":
    case "removeLabel":
    case "snooze":
    case "unsnooze":
      return true;
    default:
      return false;
  }
}

/** Change it here, and tell the server only once undo is no longer possible. */
async function holdForUndo(
  accountId: string,
  action: PlaceAction,
  partial: boolean,
  undo: UndoGroup,
): Promise<ActionResult> {
  const { threadId } = action;
  const forGood = action.type === "permanentDelete";
  const restorePlace = await rememberPlace(accountId, threadId);

  // On record before anything changes here, so that a sync running at the same
  // time does not write the old state back. The date is well past the undo
  // time, so the queue only steps in when sndMail was quit.
  const queueAfter = Math.ceil((Date.now() + UNDO_MS) / 1000) + 60;
  const operationId = await enqueuePendingOperation(
    accountId, action.type, threadId, actionToParams(action), queueAfter,
  );

  let restore: () => Promise<void>;
  if (action.type === "permanentDelete") {
    // The rows stay, or there would be nothing to bring back
    const { trashed } = await getMessageIdsByTrash(accountId, threadId);
    const hidden = {
      messageIds: action.messageIds,
      threadId: trashed.every((id) => action.messageIds.includes(id)) ? threadId : undefined,
    };
    useUndoStore.getState().hide(hidden);
    restore = async () => useUndoStore.getState().unhide(hidden);
  } else {
    restore = restorePlace;
    try {
      await applyLocalDbUpdate(accountId, action, partial);
    } catch (err) {
      await takeOperation(operationId);
      throw err;
    }
  }

  await undo.add({
    accountId,
    threadId,
    restore: async () => {
      if (!(await takeOperation(operationId))) return;
      revertOptimisticUpdate(action);
      await restore();
    },
    commit: async () => {
      if (!(await claimOperation(operationId, true))) return;
      await sendToServer(accountId, action, restore, operationId);
      // Deleted here too by now, or refused and back in the list
      if (forGood) await restore();
    },
  });
  return { success: true, queued: true };
}

/**
 * @param operationId its row in the queue, already claimed. It stays there
 *   until the server has answered, so sync leaves the conversation alone.
 */
async function sendToServer(
  accountId: string,
  action: EmailAction,
  takeBack?: () => Promise<void>,
  operationId?: string,
): Promise<ActionResult> {
  const tryLater = async (reason?: string) => {
    if (operationId) await incrementRetry(operationId, reason);
    else await enqueuePendingOperation(accountId, action.type, getResourceId(action), actionToParams(action));
  };

  // 3. If offline, queue
  if (!useUIStore.getState().isOnline) {
    await tryLater();
    await deleteLocally(accountId, action);
    return { success: true, queued: true };
  }

  // 4. Try online execution
  let data: unknown;
  try {
    data = await executeViaProvider(accountId, action);
  } catch (err) {
    const classified = classifyError(err);

    if (classified.isRetryable) {
      await tryLater(classified.message);
      await deleteLocally(accountId, action);
      return { success: true, queued: true };
    }

    // Permanent error — put everything back and say so
    revertOptimisticUpdate(action);
    try {
      if (operationId) await deleteOperation(operationId);
      await takeBack?.();
    } catch (undoErr) {
      console.warn("Could not restore the local state:", undoErr);
    }
    console.error(`Email action ${action.type} failed permanently:`, err);
    const title = failureTitle(action);
    if (title) {
      reportError(title, classified.message);
      window.dispatchEvent(new Event("sndmail-sync-done"));
    }
    return { success: false, error: classified.message };
  }

  // Outside the try: it was carried out, so a failure here must not repeat it
  await deleteLocally(accountId, action);
  if (operationId) {
    await finishOperation(operationId).catch((err) => console.warn("Could not close the action:", err));
  }
  return { success: true, data };
}

// ---------------------------------------------------------------------------
// Bulk actions
// ---------------------------------------------------------------------------

/** How many provider calls a bulk action keeps in flight at once. */
export const BULK_CONCURRENCY = 6;

export interface BulkTarget {
  accountId: string;
  threadId: string;
}

/**
 * Run one action over many threads.
 *
 * A selection used to be handled with `for … await`, one server round trip
 * after another, so trashing forty mails took forty seconds and the rows left
 * the list one per second. The optimistic removal now happens for the whole
 * selection at once, and the provider calls run a few at a time — enough to
 * be quick, few enough to be gentle on Gmail's per-minute quota (a call it
 * turns away waits in the queue; the mail stays where the user put it). Failures are collected, never thrown: one bad thread must not
 * stop the rest of the sweep.
 *
 * @param removes set when the action takes the thread out of the list: what the
 *   rows say while they fade together up front
 */
export async function runBulkAction<T extends BulkTarget>(
  targets: T[],
  run: (target: T) => Promise<unknown>,
  { removes, concurrency = BULK_CONCURRENCY }: { removes?: RowNote; concurrency?: number } = {},
): Promise<{ failed: number }> {
  if (targets.length === 0) return { failed: 0 };
  if (removes) {
    useThreadStore.getState().beginThreadRemoval(targets.map((t) => t.threadId), removes);
  }

  let failed = 0;
  await inPool(targets, concurrency, async (target) => {
    const result = (await run(target)) as ActionResult | undefined;
    if (result?.success === false) failed++;
  }, (target, err) => {
    failed++;
    console.error("Bulk action failed for thread", target.threadId, err);
  });
  return { failed };
}

// ---------------------------------------------------------------------------
// Execute a queued operation (used by queue processor)
// ---------------------------------------------------------------------------

export async function executeQueuedAction(
  accountId: string,
  operationType: string,
  params: Record<string, unknown>,
): Promise<void> {
  const action = { type: operationType, ...params } as EmailAction;
  let data: unknown;
  try {
    data = await executeViaProvider(accountId, action);
  } catch (err) {
    const classified = classifyError(err);
    const title = failureTitle(action);
    if (title && !classified.isRetryable) reportError(title, classified.message);
    throw err;
  }
  if (action.type === "sendMessage") await persistSentMessageAndNotify(accountId, action.threadId, data);
}

// ---------------------------------------------------------------------------
// Convenience wrappers
// ---------------------------------------------------------------------------

/**
 * Archive a conversation. Without `messageIds` that is all of it: a part that
 * stayed in the inbox would take the row's place the moment this one leaves.
 */
export async function archiveThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
  undo?: UndoGroup,
): Promise<ActionResult> {
  const archive = (id: string) =>
    executeEmailAction(accountId, { type: "archive", threadId: id, messageIds }, undo);
  const others = async () => {
    if (messageIds.length > 0) return;
    const parts = await getOtherParts(accountId, threadId, { label: "INBOX" });
    await Promise.all(parts.map((part) => archive(part.id)));
  };
  const [result] = await Promise.all([
    archive(threadId),
    others().catch((err) => console.warn("Could not archive the rest of the conversation:", err)),
  ]);
  return result;
}

export function trashThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
  undo?: UndoGroup,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "trash",
    threadId,
    messageIds,
  }, undo);
}

export function permanentDeleteThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
  undo?: UndoGroup,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "permanentDelete",
    threadId,
    messageIds,
  }, undo);
}

export function markThreadRead(
  accountId: string,
  threadId: string,
  messageIds: string[],
  read: boolean,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "markRead",
    threadId,
    messageIds,
    read,
  });
}

export function starThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
  starred: boolean,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "star",
    threadId,
    messageIds,
    starred,
  });
}

export function spamThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
  isSpam: boolean,
  undo?: UndoGroup,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "spam",
    threadId,
    messageIds,
    isSpam,
  }, undo);
}

export function moveThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
  folderPath: string,
  undo?: UndoGroup,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "moveToFolder",
    threadId,
    messageIds,
    folderPath,
  }, undo);
}

/**
 * On IMAP a label is a folder, so applying one is a move. The provider turns
 * the label id into the folder path; the local labels are updated here because
 * a move writes none. The server ignores those two calls.
 */
export async function moveImapThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
  labelId: string,
  fromLabelId = "INBOX",
  undo?: UndoGroup,
): Promise<ActionResult> {
  const moved = await moveThread(accountId, threadId, messageIds, labelId, undo);
  if (!moved.success) return moved;
  await addThreadLabel(accountId, threadId, labelId, undo);
  if (labelId !== fromLabelId) await removeThreadLabel(accountId, threadId, fromLabelId, undo);
  return moved;
}

export function addThreadLabel(
  accountId: string,
  threadId: string,
  labelId: string,
  undo?: UndoGroup,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "addLabel",
    threadId,
    labelId,
  }, undo);
}

export function removeThreadLabel(
  accountId: string,
  threadId: string,
  labelId: string,
  undo?: UndoGroup,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "removeLabel",
    threadId,
    labelId,
  }, undo);
}

export async function sendEmail(
  accountId: string,
  rawBase64Url: string,
  threadId?: string,
): Promise<ActionResult> {
  const result = await executeEmailAction(accountId, {
    type: "sendMessage",
    rawBase64Url,
    threadId,
  });

  // Persist a Gmail sent message before notifying views. IMAP providers do
  // this as part of sendMessage because the SMTP response has no message ID.
  if (result.success && !result.queued) await persistSentMessageAndNotify(accountId, threadId, result.data);

  return result;
}

async function persistSentMessageAndNotify(
  accountId: string,
  threadId: string | undefined,
  data: unknown,
): Promise<void> {
  const result = data as { id?: string; storedLocally?: boolean } | undefined;
  const messageId = result?.id;
  if (messageId && !result?.storedLocally) {
    try {
      const provider = await getEmailProvider(accountId);
      const parsed = await provider.fetchMessage(messageId);
      const candidateThreadId = threadId || parsed.threadId || messageId;
      const existingLabels = threadId ? await getThreadLabelIds(accountId, threadId) : [];
      const rows = await (await getDb()).select<{ message_count: number; subject: string | null; is_read: number; is_starred: number; is_important: number; has_attachments: number }[]>(
        "SELECT message_count, subject, is_read, is_starred, is_important, has_attachments FROM threads WHERE account_id = $1 AND id = $2",
        [accountId, candidateThreadId],
      );
      const existing = rows[0];
      const localThreadId = existing ? candidateThreadId : parsed.threadId || candidateThreadId;
      await upsertThread({
        id: localThreadId, accountId, subject: existing?.subject ?? parsed.subject,
        snippet: parsed.snippet, lastMessageAt: parsed.date,
        messageCount: (existing?.message_count ?? 0) + 1,
        isRead: (existing?.is_read ?? 1) === 1, isStarred: (existing?.is_starred ?? 0) === 1,
        isImportant: (existing?.is_important ?? 0) === 1,
        hasAttachments: (existing?.has_attachments ?? 0) === 1 || parsed.hasAttachments,
      });
      await upsertMessage({
        id: parsed.id, accountId, threadId: localThreadId,
        fromAddress: parsed.fromAddress, fromName: parsed.fromName,
        toAddresses: parsed.toAddresses, ccAddresses: parsed.ccAddresses,
        bccAddresses: parsed.bccAddresses, replyTo: parsed.replyTo,
        subject: parsed.subject, snippet: parsed.snippet, date: parsed.date,
        isRead: true, isStarred: parsed.isStarred, bodyHtml: parsed.bodyHtml,
        bodyText: parsed.bodyText, rawSize: parsed.rawSize, internalDate: parsed.internalDate,
        messageIdHeader: parsed.messageIdHeader, referencesHeader: parsed.referencesHeader,
        inReplyToHeader: parsed.inReplyToHeader, dispositionNotificationTo: parsed.dispositionNotificationTo,
        inSent: IN_SENT.sentFromApp, sentByMe: true,
      });
      const labels = threadId ? existingLabels : await getThreadLabelIds(accountId, localThreadId);
      await setThreadLabels(accountId, localThreadId, [...new Set([...labels, "SENT"])]);
    } catch (err) {
      console.warn("Could not persist sent Gmail message locally:", err);
    }
  }
  window.dispatchEvent(new CustomEvent("sndmail-message-sent", { detail: { accountId, threadId, messageId } }));
  window.dispatchEvent(new Event("sndmail-sync-done"));
}

export function createDraft(
  accountId: string,
  rawBase64Url: string,
  threadId?: string,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "createDraft",
    rawBase64Url,
    threadId,
  });
}

export function updateDraft(
  accountId: string,
  draftId: string,
  rawBase64Url: string,
  threadId?: string,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "updateDraft",
    draftId,
    rawBase64Url,
    threadId,
  });
}

export function deleteDraft(
  accountId: string,
  draftId: string,
): Promise<ActionResult> {
  return executeEmailAction(accountId, { type: "deleteDraft", draftId });
}
