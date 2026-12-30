import type { ReactNode } from "react";
import { ExternalLink, ListTodo } from "lucide-react";
import { useTaskStore } from "@/stores/taskStore";
import { navigateToLabel } from "@/router/navigate";
import { Tooltip } from "@/components/ui/Tooltip";
import { ThreadTaskList } from "./ThreadTaskList";

/**
 * The open conversation's tasks, above whatever else the details pane shows.
 * The pane is open by default, so a mail with tasks says so without anyone
 * asking; a mail without any gives up no space.
 */
export function ThreadTasksSection({
  accountId,
  children,
}: {
  accountId: string | null | undefined;
  children: ReactNode;
}) {
  const count = useTaskStore((s) => s.threadTasks.length);

  return (
    <div className="flex h-full flex-col">
      {accountId && count > 0 && (
        <section
          aria-label="Tasks from this email"
          className="flex max-h-[45%] shrink-0 flex-col border-b border-border-secondary"
        >
          <div className="flex items-center justify-between px-3 pt-3 pb-1">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-text-primary">
              <ListTodo size={13} className="text-accent" />
              Tasks
              <span className="font-normal text-text-tertiary">{count}</span>
            </h3>
            <Tooltip content="Open tasks page">
              <button
                onClick={() => navigateToLabel("tasks")}
                aria-label="Open tasks page"
                className="rounded p-1 text-text-tertiary transition-colors hover:bg-bg-hover hover:text-text-primary"
              >
                <ExternalLink size={13} />
              </button>
            </Tooltip>
          </div>
          <div className="min-h-0 overflow-y-auto px-1.5 pb-2">
            <ThreadTaskList accountId={accountId} />
          </div>
        </section>
      )}
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}
