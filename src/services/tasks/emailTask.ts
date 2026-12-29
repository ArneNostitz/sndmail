import { getIncompleteTaskCount, insertTask, type TaskPriority } from "@/services/db/tasks";
import { useTaskStore } from "@/stores/taskStore";
import type { TextAnchor } from "@/utils/textAnchor";
import { SHOW_TODO_EVENT, notifyTasksChanged } from "./taskSource";

/** The selected text a task is being made from, and where it was. */
export interface TaskSelection {
  accountId: string;
  threadId: string;
  text: string;
  messageId: string | null;
  rfcMessageId: string | null;
  anchor: TextAnchor | null;
}

export interface TaskFields {
  title: string;
  description?: string | null;
  priority?: TaskPriority;
  dueDate?: number | null;
  dueHasTime?: boolean;
}

/**
 * Make a task from selected text and show it beside the email, joined to that
 * text. No toast says so, because it would cover the very corner that shows it.
 */
export async function createTaskFromSelection(
  { accountId, threadId, text, messageId, rfcMessageId, anchor }: TaskSelection,
  fields: TaskFields,
): Promise<string> {
  const taskId = await insertTask({
    accountId,
    threadId,
    threadAccountId: accountId,
    ...fields,
    ...(anchor
      ? {
          sourceMessageId: messageId,
          sourceAnchor: JSON.stringify({ ...anchor, text, rfcMessageId }),
        }
      : {}),
  });
  const store = useTaskStore.getState();
  store.setIncompleteCount(await getIncompleteTaskCount(accountId));
  store.setSelectedTaskId(taskId);
  // The subject line is selected in this document; a body clears its own
  window.getSelection()?.removeAllRanges();
  notifyTasksChanged();
  window.dispatchEvent(new CustomEvent(SHOW_TODO_EVENT));
  if (anchor) store.flashTask(taskId, 2000);
  return taskId;
}
