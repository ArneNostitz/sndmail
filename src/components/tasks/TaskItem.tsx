import { useState, useCallback, useMemo } from "react";
import {
  Circle,
  CheckCircle2,
  ChevronRight,
  ChevronDown,
  Trash2,
  Pencil,
  Calendar,
  RepeatIcon,
  Link2,
  BellRing,
} from "lucide-react";
import { useTaskStore } from "@/stores/taskStore";
import { parseTextAnchor } from "@/utils/textAnchor";
import type { DbTask, TaskPriority } from "@/services/db/tasks";
import { dueState, formatDue, type DueState } from "@/services/tasks/taskDue";
import { useTimeFormat } from "@/hooks/useTimeFormat";

import { Tooltip } from "@/components/ui/Tooltip";
const PRIORITY_COLORS: Record<TaskPriority, string> = {
  none: "text-text-tertiary",
  low: "text-blue-400",
  medium: "text-amber-400",
  high: "text-orange-500",
  urgent: "text-red-500",
};

const PRIORITY_DOT_COLORS: Record<TaskPriority, string> = {
  none: "bg-text-tertiary/30",
  low: "bg-blue-400",
  medium: "bg-amber-400",
  high: "bg-orange-500",
  urgent: "bg-red-500",
};

const DUE_COLORS: Record<DueState, string> = {
  overdue: "text-red-500 bg-red-500/10",
  soon: "text-amber-500 bg-amber-500/10",
  later: "text-text-tertiary bg-bg-tertiary",
};

interface TaskItemProps {
  task: DbTask;
  subtasks?: DbTask[];
  onToggleComplete: (id: string, completed: boolean) => void;
  onSelect?: (id: string) => void;
  onDelete?: (id: string) => void;
  isSelected?: boolean;
  compact?: boolean;
}

export function TaskItem({
  task,
  subtasks,
  onToggleComplete,
  onSelect,
  onDelete,
  isSelected,
  compact,
}: TaskItemProps) {
  const [expanded, setExpanded] = useState(false);
  // Repaint when the 12/24-hour preference changes
  useTimeFormat();
  const tags: string[] = (() => {
    try {
      return JSON.parse(task.tags_json) as string[];
    } catch {
      return [];
    }
  })();

  // The words in the email this came from, unless the title already says them
  const source = useMemo(() => parseTextAnchor(task.source_anchor), [task.source_anchor]);
  const quote = source && source.text !== task.title ? source.text : null;
  const setHoveredTaskId = useTaskStore((s) => s.setHoveredTaskId);
  const linkHover = source
    ? {
        onMouseEnter: () => setHoveredTaskId(task.id),
        onMouseLeave: () => setHoveredTaskId(null),
        onFocus: () => setHoveredTaskId(task.id),
        onBlur: () => setHoveredTaskId(null),
      }
    : {};

  const hasSubtasks = subtasks && subtasks.length > 0;
  const completedSubtasks = subtasks?.filter((s) => s.is_completed).length ?? 0;
  const hasRecurrence = !!task.recurrence_rule;

  const handleToggle = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    onToggleComplete(task.id, !task.is_completed);
  }, [task.id, task.is_completed, onToggleComplete]);

  const openEditor = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    useTaskStore.getState().openTaskDialog({ task });
  }, [task]);

  const handleDelete = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    onDelete?.(task.id);
  }, [task.id, onDelete]);

  return (
    <div>
      <div
        onClick={() => onSelect?.(task.id)}
        onDoubleClick={openEditor}
        {...linkHover}
        data-todo-row={source ? task.id : undefined}
        className={`task-row group flex items-start gap-2 px-3 py-2.5 rounded-xl cursor-pointer transition-all duration-200 ${
          isSelected ? "bg-accent/10 border border-accent/20 shadow-[0_6px_18px_rgba(79,70,229,0.08)]" : "hover:bg-white/60 dark:hover:bg-white/5 border border-transparent"
        } ${task.is_completed ? "opacity-60" : ""}`}
      >
        {/* Checkbox */}
        <button onClick={handleToggle} onDoubleClick={(e) => e.stopPropagation()} className="task-check mt-0.5 shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50">
          {task.is_completed ? (
            <CheckCircle2 size={16} className="text-success" />
          ) : (
            <Circle size={16} className={PRIORITY_COLORS[task.priority]} />
          )}
        </button>

        {/* Content */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            {task.priority !== "none" && (
              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${PRIORITY_DOT_COLORS[task.priority]}`} />
            )}
            <span
              className={`min-w-0 text-sm line-clamp-2 break-words ${
                task.is_completed ? "line-through text-text-tertiary" : "text-text-primary"
              }`}
            >
              {task.title}
            </span>
            {/* A follow-up reminder is a task with a bell — same list, same
                due date, but it is waiting on someone else, not on you */}
            {task.kind === "reminder" && (
              <BellRing size={11} className="shrink-0 text-accent" aria-label="Follow-up reminder" />
            )}
          </div>

          {!compact && quote && (
            <p className="mt-0.5 line-clamp-2 border-l-2 border-accent/40 pl-2 text-xs text-text-tertiary">
              {quote}
            </p>
          )}

          {!compact && task.description && (
            <p className="mt-0.5 line-clamp-2 break-words text-xs text-text-secondary">{task.description}</p>
          )}

          {!compact && (
            <div className="flex items-center gap-2 mt-1 flex-wrap">
              <Tooltip content={task.due_date ? "Change when this is due" : "Set a due date"}><button
                onClick={(e) => {
                  e.stopPropagation();
                  useTaskStore.getState().openTaskDialog({ task, focusDue: true });
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                className={`inline-flex items-center gap-1 text-[0.6875rem] px-1.5 py-0.5 rounded-full ${
                  task.due_date
                    ? `${DUE_COLORS[task.is_completed ? "later" : dueState(task.due_date, task.due_has_time === 1)]} hover:brightness-95`
                    : "text-text-tertiary hover:text-accent hover:bg-bg-hover transition-colors opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                }`}
              >
                <Calendar size={10} />
                {task.due_date ? formatDue(task.due_date, task.due_has_time === 1) : "Due"}
              </button></Tooltip>
              {hasRecurrence && (
                <span className="inline-flex items-center gap-0.5 text-[0.6875rem] text-text-tertiary">
                  <RepeatIcon size={10} />
                </span>
              )}
              {task.thread_id && (
                <span className="inline-flex items-center gap-0.5 text-[0.6875rem] text-accent/70">
                  <Link2 size={10} />
                </span>
              )}
              {hasSubtasks && (
                <span className="text-[0.6875rem] text-text-tertiary">
                  {completedSubtasks}/{subtasks.length}
                </span>
              )}
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="text-[0.625rem] px-1.5 py-0.5 rounded-full bg-accent/10 text-accent"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="flex items-center gap-1 shrink-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity" onDoubleClick={(e) => e.stopPropagation()}>
          {hasSubtasks && (
            <button
              onClick={(e) => { e.stopPropagation(); setExpanded(!expanded); }}
              className="p-0.5 text-text-tertiary hover:text-text-primary"
            >
              {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>
          )}
          <Tooltip content="Edit task"><button
            onClick={openEditor}
            aria-label="Edit task"
            className="p-0.5 text-text-tertiary hover:text-text-primary transition-colors"
          >
            <Pencil size={13} />
          </button></Tooltip>
          {onDelete && (
            <button
              onClick={handleDelete}
              className="p-0.5 text-text-tertiary hover:text-danger transition-colors"
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Subtasks */}
      {expanded && hasSubtasks && (
        <div className="ml-7 mt-0.5 space-y-0.5">
          {subtasks.map((sub) => (
            <TaskItem
              key={sub.id}
              task={sub}
              onToggleComplete={onToggleComplete}
              onSelect={onSelect}
              compact
            />
          ))}
        </div>
      )}
    </div>
  );
}
