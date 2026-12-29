import { useMemo } from "react";
import { useTaskStore } from "@/stores/taskStore";
import { useContextMenuStore } from "@/stores/contextMenuStore";
import { parseTextAnchor, subjectAnchor } from "@/utils/textAnchor";

interface SubjectWithTodosProps {
  subject: string | null;
  accountId: string | null | undefined;
  threadId: string;
}

/**
 * The subject line, which can be made into a task like any other part of the
 * mail. React owns this text, so the whole line stands for the task rather
 * than a mark inside it.
 */
export function SubjectWithTodos({ subject, accountId, threadId }: SubjectWithTodosProps) {
  const threadTasks = useTaskStore((s) => s.threadTasks);
  const taskIds = useMemo(
    () => threadTasks
      .filter((task) => parseTextAnchor(task.source_anchor)?.field === "subject")
      .map((task) => task.id),
    [threadTasks],
  );
  const active = useTaskStore((s) => s.hoveredTaskId !== null && taskIds.includes(s.hoveredTaskId));

  const offerTask = (event: React.MouseEvent) => {
    const text = window.getSelection()?.toString().replace(/\s+/g, " ").trim();
    if (!text || !accountId || !subject?.replace(/\s+/g, " ").includes(text)) return;
    useContextMenuStore.getState().openMenu("textSelection", { x: event.clientX, y: event.clientY }, {
      accountId,
      threadId,
      text,
      getAnchor: () => subjectAnchor(text),
    });
  };

  return (
    <span
      onMouseUp={offerTask}
      data-todo-subject={taskIds.length > 0 ? taskIds.join(" ") : undefined}
      onMouseEnter={taskIds[0] ? () => useTaskStore.getState().setHoveredTaskId(taskIds[0]!) : undefined}
      onMouseLeave={taskIds[0] ? () => useTaskStore.getState().setHoveredTaskId(null) : undefined}
      className={
        taskIds.length > 0
          ? `rounded-sm underline decoration-accent/50 decoration-2 underline-offset-4 ${active ? "bg-accent/20" : ""}`
          : undefined
      }
    >
      {subject ?? "(No subject)"}
    </span>
  );
}
