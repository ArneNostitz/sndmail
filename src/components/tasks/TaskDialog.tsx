import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { updateTask, type TaskPriority } from "@/services/db/tasks";
import { createTaskFromSelection } from "@/services/tasks/emailTask";
import { dayInput, dueInputs, makeDue } from "@/services/tasks/taskDue";
import { notifyTasksChanged } from "@/services/tasks/taskSource";
import { useTaskStore, type TaskDialogRequest } from "@/stores/taskStore";
import { reportError } from "@/stores/toastStore";
import { parseTextAnchor } from "@/utils/textAnchor";

const PRIORITIES: { value: TaskPriority; label: string }[] = [
  { value: "none", label: "None" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "urgent", label: "Urgent" },
];

const FIELD =
  "w-full rounded-md border border-border-primary bg-bg-tertiary px-3 py-1.5 text-sm text-text-primary outline-none focus:border-accent";
const LABEL = "mb-1 block text-xs font-medium text-text-secondary";

/** The days a task is usually due, so the common cases are one click. */
function quickDays(): { label: string; day: string }[] {
  const ahead = (days: number) => {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return dayInput(date);
  };
  return [
    { label: "Today", day: ahead(0) },
    { label: "Tomorrow", day: ahead(1) },
    { label: "Next week", day: ahead(7) },
  ];
}

/**
 * Asks for a new task's text, or edits an existing task. One instance per
 * window, opened from anywhere through `taskStore.openTaskDialog`.
 */
export function TaskDialog() {
  const request = useTaskStore((s) => s.taskDialog);
  // Keyed so each request starts from its own values
  return request ? <TaskForm key={request.key} request={request} /> : null;
}

function TaskForm({ request }: { request: TaskDialogRequest }) {
  const task = request.task ?? null;
  const close = () => useTaskStore.getState().closeTaskDialog();
  const [title, setTitle] = useState(task?.title ?? request.selection?.text ?? "");
  const [notes, setNotes] = useState(task?.description ?? "");
  const [priority, setPriority] = useState<TaskPriority>(task?.priority ?? "none");
  const initialDue = useMemo(
    () => dueInputs({ dueDate: task?.due_date ?? null, dueHasTime: task?.due_has_time === 1 }),
    [task],
  );
  const [day, setDay] = useState(initialDue.day);
  const [time, setTime] = useState(initialDue.time);
  const [saving, setSaving] = useState(false);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const dayRef = useRef<HTMLInputElement>(null);
  const id = useId();

  // The email's words are only a suggestion: selected, so typing replaces them
  useEffect(() => {
    const timer = setTimeout(() => {
      if (request.focusDue) {
        dayRef.current?.focus();
      } else {
        titleRef.current?.focus();
        titleRef.current?.select();
      }
    }, 50);
    return () => clearTimeout(timer);
  }, [request.focusDue]);

  const quote = request.selection?.text ?? parseTextAnchor(task?.source_anchor)?.text ?? null;

  const save = async () => {
    const cleanTitle = title.replace(/\s+/g, " ").trim();
    if (!cleanTitle || saving) return;
    setSaving(true);
    const fields = {
      title: cleanTitle,
      description: notes.trim() || null,
      priority,
      ...makeDue(day, time),
    };
    try {
      if (task) {
        await updateTask(task.id, fields);
        notifyTasksChanged();
      } else if (request.selection) {
        await createTaskFromSelection(request.selection, fields);
      }
      close();
    } catch (err) {
      reportError(task ? "Could not save the task" : "Could not create task", err);
      setSaving(false);
    }
  };

  // Nothing typed here may reach the mail shortcuts behind the dialog
  const handleKeyDown = (event: React.KeyboardEvent) => {
    event.stopPropagation();
    if (event.key === "Escape") {
      close();
    } else if (
      event.key === "Enter" &&
      !event.nativeEvent.isComposing &&
      (event.metaKey || event.ctrlKey || event.target === titleRef.current)
    ) {
      event.preventDefault();
      void save();
    }
  };

  return (
    <Modal isOpen onClose={close} title={task ? "Edit task" : "New task"} width="w-[26rem] max-w-[90vw]">
      <div className="space-y-3 p-4" onKeyDown={handleKeyDown}>
        <div>
          <label htmlFor={`${id}-title`} className={LABEL}>What needs to be done?</label>
          <textarea
            id={`${id}-title`}
            ref={titleRef}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            rows={2}
            className={`${FIELD} max-h-40 resize-none [field-sizing:content]`}
          />
        </div>
        {quote && quote !== title && (
          <div>
            <span className={LABEL}>From the email</span>
            <p className="line-clamp-3 break-words border-l-2 border-accent/40 pl-2 text-xs text-text-tertiary">{quote}</p>
          </div>
        )}
        <div>
          <label htmlFor={`${id}-notes`} className={LABEL}>Notes</label>
          <textarea
            id={`${id}-notes`}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            className={`${FIELD} max-h-40 resize-none [field-sizing:content]`}
          />
        </div>
        <div>
          <div className="flex gap-3">
            <div className="flex-1">
              <label htmlFor={`${id}-day`} className={LABEL}>Due date</label>
              <input id={`${id}-day`} ref={dayRef} type="date" value={day} onChange={(e) => setDay(e.target.value)} className={FIELD} />
            </div>
            <div className="flex-1">
              <label htmlFor={`${id}-time`} className={LABEL}>Time (optional)</label>
              <input
                id={`${id}-time`}
                type="time"
                value={time}
                onChange={(e) => {
                  setTime(e.target.value);
                  // A time alone means today
                  if (e.target.value && !day) setDay(dayInput(new Date()));
                }}
                className={FIELD}
              />
            </div>
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {quickDays().map((option) => (
              <button
                key={option.label}
                type="button"
                aria-pressed={day === option.day}
                onClick={() => setDay(option.day)}
                className={`rounded-full px-2 py-0.5 text-xs transition-colors ${
                  day === option.day
                    ? "bg-accent/15 text-accent"
                    : "bg-bg-tertiary text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                }`}
              >
                {option.label}
              </button>
            ))}
            {time && (
              <button type="button" onClick={() => setTime("")} className="px-1 text-xs text-text-tertiary hover:text-text-primary">
                No time
              </button>
            )}
            {day && (
              <button
                type="button"
                onClick={() => { setDay(""); setTime(""); }}
                className="px-1 text-xs text-text-tertiary hover:text-danger"
              >
                No due date
              </button>
            )}
          </div>
        </div>
        <div>
          <label htmlFor={`${id}-priority`} className={LABEL}>Priority</label>
          <select
            id={`${id}-priority`}
            value={priority}
            onChange={(e) => setPriority(e.target.value as TaskPriority)}
            className={FIELD}
          >
            {PRIORITIES.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={close}>Cancel</Button>
          <Button variant="primary" onClick={() => void save()} disabled={!title.trim() || saving}>
            {task ? "Save" : "Create task"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
