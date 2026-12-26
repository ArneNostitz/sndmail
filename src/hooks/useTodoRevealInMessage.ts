import { useEffect } from "react";
import type { DbMessage } from "@/services/db/messages";
import { bodyShowsAnchor } from "@/services/tasks/taskSource";
import { useTaskStore } from "@/stores/taskStore";
import { parseTextAnchor } from "@/utils/textAnchor";

/**
 * Open a message when a task made from its text is picked, showing the full
 * body if that text is in the part the trim hides. Scrolling to it is the
 * thread's job (`useRevealTodo`).
 */
export function useTodoRevealInMessage(
  message: DbMessage,
  trimmed: { html: string | null; text: string | null },
  onExpand: () => void,
  onShowFull: () => void,
): void {
  const task = useTaskStore((s) =>
    s.revealTask?.source_message_id === message.id &&
    s.revealTask.thread_account_id === message.account_id ? s.revealTask : null);

  useEffect(() => {
    const anchor = parseTextAnchor(task?.source_anchor);
    if (!anchor || anchor.field === "subject") return;
    onExpand();
    if (!bodyShowsAnchor(trimmed.html, trimmed.text, anchor)) onShowFull();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one run per request
  }, [task]);
}
