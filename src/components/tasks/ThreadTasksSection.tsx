import { useCallback } from "react";
import { ExternalLink } from "lucide-react";
import { useTaskStore } from "@/stores/taskStore";
import { getIncompleteTaskCount, insertTask } from "@/services/db/tasks";
import { notifyTasksChanged } from "@/services/tasks/taskSource";
import { reportError } from "@/stores/toastStore";
import { navigateToLabel } from "@/router/navigate";
import { Tooltip } from "@/components/ui/Tooltip";
import { DetailsSection } from "@/components/email/DetailsSection";
import { TaskQuickAdd } from "./TaskQuickAdd";
import { ThreadTaskList } from "./ThreadTaskList";

export const TASKS_SECTION = "tasks";

/** The open conversation's tasks in the side panel, with a field to add one. */
export function ThreadTasksSection({ accountId, threadId }: { accountId: string; threadId: string }) {
  const count = useTaskStore((s) => s.threadTasks.length);

  const handleAdd = useCallback(async (title: string) => {
    try {
      await insertTask({ accountId, title, threadId, threadAccountId: accountId });
    } catch (err) {
      reportError("Could not add the task", err);
      throw err;
    }
    notifyTasksChanged();
    getIncompleteTaskCount(accountId)
      .then((open) => useTaskStore.getState().setIncompleteCount(open))
      .catch((err) => console.warn("Could not count the open tasks:", err));
  }, [accountId, threadId]);

  return (
    <DetailsSection
      id={TASKS_SECTION}
      title="Tasks"
      count={count}
      action={
        <Tooltip content="Open tasks page">
          <button
            onClick={() => navigateToLabel("tasks")}
            aria-label="Open tasks page"
            className="rounded p-1 text-text-tertiary transition-colors hover:bg-bg-hover hover:text-text-primary"
          >
            <ExternalLink size={13} />
          </button>
        </Tooltip>
      }
    >
      <div className="-mx-1.5">
        {count > 0 && <ThreadTaskList accountId={accountId} />}
        <TaskQuickAdd onAdd={handleAdd} placeholder="Add a task…" />
      </div>
    </DetailsSection>
  );
}
