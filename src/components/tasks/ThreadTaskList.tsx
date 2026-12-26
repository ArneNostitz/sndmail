import { useCallback, useEffect, useState } from "react";
import { useTaskStore } from "@/stores/taskStore";
import {
  completeTask,
  deleteTask as dbDeleteTask,
  getIncompleteTaskCount,
  getSubtasks,
  uncompleteTask,
  type DbTask,
} from "@/services/db/tasks";
import { handleRecurringTaskCompletion } from "@/services/tasks/taskManager";
import { notifyTasksChanged } from "@/services/tasks/taskSource";
import { reportError } from "@/stores/toastStore";
import { TaskItem } from "./TaskItem";

/** The tasks of the open conversation. Picking one goes to its text. */
export function ThreadTaskList({ accountId }: { accountId: string }) {
  const threadTasks = useTaskStore((s) => s.threadTasks);
  const selectedTaskId = useTaskStore((s) => s.selectedTaskId);
  const [subtaskMap, setSubtaskMap] = useState<Record<string, DbTask[]>>({});

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const map: Record<string, DbTask[]> = {};
      for (const task of threadTasks) {
        const subs = await getSubtasks(task.id);
        if (subs.length > 0) map[task.id] = subs;
      }
      if (!cancelled) setSubtaskMap(map);
    })().catch((err) => console.warn("Could not load subtasks:", err));
    return () => { cancelled = true; };
  }, [threadTasks]);

  const change = useCallback(async (write: () => Promise<unknown>) => {
    try {
      await write();
      useTaskStore.getState().setIncompleteCount(await getIncompleteTaskCount(accountId));
    } catch (err) {
      reportError("Could not update the task", err);
    }
    notifyTasksChanged();
  }, [accountId]);

  const handleToggleComplete = useCallback((id: string, completed: boolean) => {
    const recurring = threadTasks.find((task) => task.id === id)?.recurrence_rule;
    void change(() =>
      !completed ? uncompleteTask(id) : recurring ? handleRecurringTaskCompletion(id) : completeTask(id));
  }, [change, threadTasks]);

  const handleSelect = useCallback((id: string) => {
    const store = useTaskStore.getState();
    store.setSelectedTaskId(id);
    store.requestReveal(store.threadTasks.find((task) => task.id === id) ?? null);
  }, []);

  return (
    <div className="space-y-1.5">
      {threadTasks.map((task) => (
        <TaskItem
          key={task.id}
          task={task}
          subtasks={subtaskMap[task.id]}
          onToggleComplete={handleToggleComplete}
          onSelect={handleSelect}
          onDelete={(id) => void change(() => dbDeleteTask(id))}
          isSelected={selectedTaskId === task.id}
        />
      ))}
    </div>
  );
}
