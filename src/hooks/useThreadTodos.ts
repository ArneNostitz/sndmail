import { useEffect, useMemo, useState } from "react";
import { getTasksForThreads, type DbTask } from "@/services/db/tasks";
import type { DbMessage } from "@/services/db/messages";
import { TASKS_CHANGED_EVENT, resolveSourceMessages } from "@/services/tasks/taskSource";
import { useTaskStore } from "@/stores/taskStore";
import { reportError } from "@/stores/toastStore";

/**
 * Keep `taskStore.threadTasks` on the tasks of the conversation being shown.
 * The email bodies draw their marks from there and the sidebars their lists.
 * Takes several thread ids, since a merged conversation is more than one.
 */
export function useThreadTodos(
  accountId: string | null | undefined,
  threadIds: readonly string[],
  messages: readonly DbMessage[],
): void {
  const setThreadTasks = useTaskStore((s) => s.setThreadTasks);
  const threadKey = threadIds.join("\u0000");
  const [tasks, setTasks] = useState<DbTask[]>([]);

  useEffect(() => {
    let cancelled = false;
    // Only the newest request may answer, or a slow one undoes a change
    let request = 0;
    const load = () => {
      if (!accountId) return;
      const current = ++request;
      getTasksForThreads(accountId, threadKey.split("\u0000"))
        .then((loaded) => {
          if (!cancelled && current === request) setTasks(loaded);
        })
        .catch((err) => {
          if (!cancelled) reportError("Could not load the tasks for this email", err);
        });
    };
    load();
    window.addEventListener(TASKS_CHANGED_EVENT, load);
    return () => {
      cancelled = true;
      window.removeEventListener(TASKS_CHANGED_EVENT, load);
      setTasks([]);
    };
  }, [accountId, threadKey]);

  const resolved = useMemo(() => resolveSourceMessages(tasks, messages), [tasks, messages]);
  useEffect(() => {
    setThreadTasks(resolved);
  }, [resolved, setThreadTasks]);
  useEffect(() => () => {
    setThreadTasks([]);
    useTaskStore.getState().setHoveredTaskId(null);
  }, [setThreadTasks]);
}
