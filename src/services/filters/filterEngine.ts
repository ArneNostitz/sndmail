import type { FilterCriteria, FilterActions } from "../db/filters";
import { getEnabledFiltersForAccount } from "../db/filters";
import type { ParsedMessage } from "../gmail/messageParser";
import { isFullAddress } from "@/utils/emailUtils";
import {
  addThreadLabel,
  removeThreadLabel,
  markThreadRead,
  starThread,
  moveImapThread,
  archiveThread,
  trashThread,
} from "../emailActions";
import { getAccount } from "../db/accounts";
import { reportError } from "@/stores/toastStore";
import { pinThread } from "../db/threads";
import { setThreadCategory } from "../db/threadCategories";
import { getTasksForThread, insertTask } from "../db/tasks";
import { notifyTasksChanged } from "../tasks/taskSource";
import { snoozeThread } from "../snooze/snoozeManager";
import { getSnoozePresets } from "../snooze/presets";
import { useTaskStore } from "@/stores/taskStore";
import { useThreadStore } from "@/stores/threadStore";

/**
 * Check if a parsed message matches the given filter criteria.
 * All set criteria must match (AND logic). Matching is case-insensitive substring,
 * except that a complete address in From means exactly that sender: as a
 * substring, bob@x.com also matched notbob@x.com.
 */
export function messageMatchesFilter(
  message: ParsedMessage,
  criteria: FilterCriteria,
): boolean {
  if (criteria.from) {
    if (isFullAddress(criteria.from)) {
      if ((message.fromAddress ?? "").trim().toLowerCase() !== criteria.from.trim().toLowerCase()) return false;
    }
    const fromStr = `${message.fromName ?? ""} ${message.fromAddress ?? ""}`.toLowerCase();
    if (!fromStr.includes(criteria.from.trim().toLowerCase())) return false;
  }

  if (criteria.to) {
    const toStr = (message.toAddresses ?? "").toLowerCase();
    if (!toStr.includes(criteria.to.toLowerCase())) return false;
  }

  if (criteria.subject) {
    const subjectStr = (message.subject ?? "").toLowerCase();
    if (!subjectStr.includes(criteria.subject.toLowerCase())) return false;
  }

  if (criteria.body) {
    const bodyStr = `${message.bodyText ?? ""} ${message.bodyHtml ?? ""}`.toLowerCase();
    if (!bodyStr.includes(criteria.body.toLowerCase())) return false;
  }

  if (criteria.hasAttachment) {
    if (!message.hasAttachments) return false;
  }

  return true;
}

export interface FilterResult {
  addLabelIds: string[];
  removeLabelIds: string[];
  markRead: boolean;
  star: boolean;
  /** A rule asked for this one to be announced, whatever the filters say. */
  notify: boolean;
  important?: boolean;
  pin?: boolean;
  category?: FilterActions["category"];
  snooze?: FilterActions["snooze"];
  /** The email a task is made from. */
  taskFrom?: ParsedMessage;
}

/**
 * Compute the aggregate label/flag changes from a set of filter actions.
 */
export function computeFilterActions(actions: FilterActions): FilterResult {
  const addLabelIds: string[] = [];
  const removeLabelIds: string[] = [];

  if (actions.applyLabel) {
    addLabelIds.push(actions.applyLabel);
  }

  if (actions.archive) {
    removeLabelIds.push("INBOX");
  }

  if (actions.trash) {
    addLabelIds.push("TRASH");
    removeLabelIds.push("INBOX");
  }

  if (actions.star) {
    addLabelIds.push("STARRED");
  }

  return {
    addLabelIds,
    removeLabelIds,
    markRead: actions.markRead ?? false,
    star: Boolean(actions.star || actions.important),
    notify: actions.notify ?? false,
    ...(actions.important ? { important: true } : {}),
    ...(actions.pin ? { pin: true } : {}),
    ...(actions.category ? { category: actions.category } : {}),
    ...(actions.snooze ? { snooze: actions.snooze } : {}),
  };
}

/** What a rule does in sndMail alone, without telling the server. */
async function applyLocalFilterResult(accountId: string, threadId: string, result: FilterResult): Promise<void> {
  if (result.category) await setThreadCategory(accountId, threadId, result.category, true);
  if (result.pin) {
    await pinThread(accountId, threadId);
    useThreadStore.getState().updateThread(threadId, { isPinned: true });
  }
  if (result.taskFrom) await addTask(accountId, result.taskFrom);
}

/** One open task per conversation: a second email in it adds no second one. */
async function addTask(accountId: string, message: ParsedMessage): Promise<void> {
  const id = `rule:${accountId}:${message.id}`;
  const tasks = await getTasksForThread(accountId, message.threadId);
  if (tasks.some((task) => task.id === id || (!task.is_completed && task.kind !== "reminder"))) return;
  await insertTask({
    id,
    accountId,
    title: message.subject?.trim() || `Email from ${message.fromName || message.fromAddress || "unknown sender"}`,
    threadId: message.threadId,
    threadAccountId: accountId,
  });
  const store = useTaskStore.getState();
  store.setIncompleteCount(store.incompleteCount + 1);
  notifyTasksChanged();
}

async function snooze(accountId: string, threadId: string, preset: FilterActions["snooze"]): Promise<void> {
  const until = getSnoozePresets().find(({ id }) => id === preset)?.timestamp;
  if (until) await snoozeThread(accountId, threadId, until);
}

/**
 * IMAP has folders, not labels, so a message goes to exactly one place: Trash,
 * else the rule's label (a folder), else snoozed, else the archive. Only `messageIds` (the
 * new inbox mail) are touched, never the thread's copies in Sent.
 */
async function applyImapFilterResult(
  accountId: string,
  threadId: string,
  messageIds: string[],
  binned: Set<string>,
  result: FilterResult,
): Promise<void> {
  // A refusal is reported by the action itself
  // Flags first: a move gives the message a new UID
  if (result.markRead) await markThreadRead(accountId, threadId, messageIds, true);
  if (result.star) await starThread(accountId, threadId, messageIds, true);

  const folderLabel = result.addLabelIds.find((id) => id !== "STARRED");
  if (binned.size > 0) await trashThread(accountId, threadId, [...binned]);
  const rest = messageIds.filter((id) => !binned.has(id));
  if (rest.length === 0) return;
  if (folderLabel) {
    await moveImapThread(accountId, threadId, rest, folderLabel);
  } else if (result.snooze) {
    await snooze(accountId, threadId, result.snooze);
  } else if (result.removeLabelIds.includes("INBOX")) {
    await archiveThread(accountId, threadId, rest);
  }
}

/**
 * Apply all enabled filters to a set of new messages for the given account.
 * Modifies threads through emailActions (Gmail or IMAP) and updates local DB.
 */
export async function applyFiltersToMessages(
  accountId: string,
  messages: ParsedMessage[],
): Promise<void> {
  const filters = await getEnabledFiltersForAccount(accountId);
  if (filters.length === 0) return;

  // Pre-parse filter JSON once (not per-message) to avoid O(M×F) parse operations
  const parsedFilters = filters.flatMap((filter) => {
    try {
      return [{
        criteria: JSON.parse(filter.criteria_json) as FilterCriteria,
        actions: JSON.parse(filter.actions_json) as FilterActions,
      }];
    } catch {
      return [];
    }
  });
  if (parsedFilters.length === 0) return;

  // Group actions by threadId so we can batch modifications
  const threadActions = new Map<string, FilterResult>();
  // Deleting is per message: a rule about one sender must not take the replies
  // of others in the same conversation
  const trashIds = new Map<string, Set<string>>();

  for (const msg of messages) {
    for (const { criteria, actions } of parsedFilters) {
      if (messageMatchesFilter(msg, criteria)) {
        if (actions.trash) {
          trashIds.set(msg.threadId, (trashIds.get(msg.threadId) ?? new Set()).add(msg.id));
        }
        const result = computeFilterActions({ ...actions, trash: false });
        if (actions.addTask) result.taskFrom = msg;
        const existing = threadActions.get(msg.threadId);
        if (existing) {
          // Merge results
          existing.addLabelIds.push(...result.addLabelIds);
          existing.removeLabelIds.push(...result.removeLabelIds);
          existing.markRead = existing.markRead || result.markRead;
          existing.notify = existing.notify || result.notify;
          existing.star = existing.star || result.star;
          existing.important = existing.important || result.important;
          existing.pin = existing.pin || result.pin;
          existing.category = result.category ?? existing.category;
          existing.snooze = result.snooze ?? existing.snooze;
          existing.taskFrom = existing.taskFrom ?? result.taskFrom;
        } else {
          threadActions.set(msg.threadId, result);
        }
      }
    }
  }

  if (threadActions.size === 0) return;
  const isImap = (await getAccount(accountId))?.provider === "imap";

  // Apply combined actions per thread in parallel
  await Promise.allSettled(
    [...threadActions].map(async ([threadId, result]) => {
      const addLabels = [...new Set([...result.addLabelIds, ...(result.important ? ["IMPORTANT"] : [])])];
      const binned = trashIds.get(threadId);
      // Snoozing takes it out of the inbox itself and brings it back later
      const snoozes = result.snooze && !binned;
      const removeLabels = [...new Set(result.removeLabelIds)].filter((id) => !(snoozes && id === "INBOX"));

      try {
        await applyLocalFilterResult(accountId, threadId, result);
        if (isImap) {
          const messageIds = messages.filter((m) => m.threadId === threadId).map((m) => m.id);
          await applyImapFilterResult(accountId, threadId, messageIds, binned ?? new Set(), result);
          return;
        }

        // Apply label changes via provider
        for (const labelId of addLabels) {
          await addThreadLabel(accountId, threadId, labelId);
        }
        for (const labelId of removeLabels) {
          await removeThreadLabel(accountId, threadId, labelId);
        }

        // Mark as read via provider
        if (result.markRead) {
          await markThreadRead(accountId, threadId, [], true);
        }

        // Star via provider
        if (result.star) {
          await starThread(accountId, threadId, [], true);
        }

        if (snoozes) await snooze(accountId, threadId, result.snooze);
        if (binned) await trashThread(accountId, threadId, [...binned]);
      } catch (err) {
        reportError("Mail rule failed", err);
      }
    }),
  );
}

/**
 * Ids of the messages a rule wants announced.
 *
 * Notifications are decided before filters are applied — a rule that archives
 * a message should still be able to say "but tell me about it" — so this
 * evaluates the rules without acting on them.
 */
export async function messagesRequestingNotify(
  accountId: string,
  messages: Pick<ParsedMessage, "id" | "fromAddress" | "subject" | "toAddresses">[],
): Promise<Set<string>> {
  const requested = new Set<string>();
  if (messages.length === 0) return requested;

  const { getEnabledFiltersForAccount } = await import("@/services/db/filters");
  let rules;
  try {
    rules = await getEnabledFiltersForAccount(accountId);
  } catch {
    return requested;
  }

  for (const rule of rules) {
    let criteria, actions;
    try {
      criteria = JSON.parse(rule.criteria_json);
      actions = JSON.parse(rule.actions_json);
    } catch {
      continue;
    }
    if (!actions?.notify) continue;
    for (const msg of messages) {
      // Only the fields the criteria read are needed to decide a match
      if (messageMatchesFilter(msg as ParsedMessage, criteria)) requested.add(msg.id);
    }
  }
  return requested;
}
