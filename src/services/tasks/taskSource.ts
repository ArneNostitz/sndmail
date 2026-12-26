import type { DbTask } from "@/services/db/tasks";
import type { DbMessage } from "@/services/db/messages";
import { sanitizeHtml } from "@/utils/sanitize";
import {
  TODO_MARK_ATTR,
  containsTextAnchor,
  parseTextAnchor,
  type TextAnchor,
} from "@/utils/textAnchor";

/** Fired after any change to the tasks table made outside the Tasks page. */
export const TASKS_CHANGED_EVENT = "sndmail-tasks-changed";
/** Fired when a task in an email should be brought to view beside it. */
export const SHOW_TODO_EVENT = "sndmail-show-todo";

export function notifyTasksChanged(): void {
  window.dispatchEvent(new CustomEvent(TASKS_CHANGED_EVENT));
}

const MAX_TITLE_LENGTH = 120;

/**
 * A title from selected text. A selected paragraph makes an unreadable title,
 * so a long one is cut at a word and kept whole in the description.
 */
export function taskFromSelection(text: string): { title: string; description?: string } {
  if (text.length <= MAX_TITLE_LENGTH) return { title: text };
  const cut = text.slice(0, MAX_TITLE_LENGTH);
  const lastSpace = cut.lastIndexOf(" ");
  return {
    title: `${cut.slice(0, lastSpace > MAX_TITLE_LENGTH / 2 ? lastSpace : MAX_TITLE_LENGTH)}…`,
    description: text,
  };
}

/**
 * Point tasks at the messages as they are stored now. Moving an IMAP mail to
 * another folder gives it a new local id; its RFC Message-ID stays the same.
 */
export function resolveSourceMessages(
  tasks: DbTask[],
  messages: readonly Pick<DbMessage, "id" | "message_id_header">[],
): DbTask[] {
  const ids = new Set(messages.map((message) => message.id));
  return tasks.map((task) => {
    if (!task.source_message_id || ids.has(task.source_message_id)) return task;
    const rfcId = parseTextAnchor(task.source_anchor)?.rfcMessageId;
    const moved = rfcId ? messages.find((message) => message.message_id_header === rfcId) : undefined;
    return moved ? { ...task, source_message_id: moved.id } : task;
  });
}

export interface TodoMark {
  id: string;
  anchor: TextAnchor;
  done: boolean;
}

/** The tasks made from the body of one message. */
export function todoMarksForMessage(
  tasks: readonly DbTask[],
  accountId: string | null | undefined,
  messageId: string | null | undefined,
): TodoMark[] {
  if (!accountId || !messageId) return [];
  return tasks.flatMap((task) => {
    if (task.source_message_id !== messageId || task.thread_account_id !== accountId) return [];
    const anchor = parseTextAnchor(task.source_anchor);
    if (!anchor || anchor.field === "subject") return [];
    return [{ id: task.id, anchor, done: task.is_completed === 1 }];
  });
}

/** Whether a rendered body (trimmed, usually) still shows the anchored text. */
export function bodyShowsAnchor(
  html: string | null,
  text: string | null,
  anchor: TextAnchor,
): boolean {
  const body = new DOMParser().parseFromString(html ? sanitizeHtml(html) : "", "text/html").body;
  if (!html) body.textContent = text ?? "";
  return containsTextAnchor(body, anchor);
}

export interface TodoTarget {
  elements: HTMLElement[];
  /** The email frame the elements are in, or null for the subject line. */
  frame: HTMLIFrameElement | null;
}

/** Find where a task's text is drawn inside `root`, email frames included. */
export function findTodoTarget(root: HTMLElement, taskId: string): TodoTarget | null {
  for (const subject of root.querySelectorAll<HTMLElement>("[data-todo-subject]")) {
    if (subject.dataset.todoSubject?.split(" ").includes(taskId)) {
      return { elements: [subject], frame: null };
    }
  }
  const selector = `mark[${TODO_MARK_ATTR}=${JSON.stringify(taskId)}]`;
  for (const frame of root.querySelectorAll("iframe")) {
    const elements = frame.contentDocument?.querySelectorAll<HTMLElement>(selector);
    if (elements && elements.length > 0) return { elements: [...elements], frame };
  }
  return null;
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Where the first line of the text is, in window coordinates. */
export function todoTargetBox({ elements, frame }: TodoTarget): Box | null {
  const rect = elements[0]?.getClientRects()[0];
  if (!rect) return null;
  const origin = frame?.getBoundingClientRect();
  const x = origin?.left ?? 0;
  const y = origin?.top ?? 0;
  return { left: x + rect.left, right: x + rect.right, top: y + rect.top, bottom: y + rect.bottom };
}

/** The nearest ancestor that scrolls vertically. */
export function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
  }
  return null;
}

export interface TodoLine {
  from: { x: number; y: number };
  to: { x: number; y: number };
  path: string;
  /** False when the text is scrolled out of view and the line stops short. */
  reachesText: boolean;
}

const centreY = (box: Box) => (box.top + box.bottom) / 2;

/**
 * A curve between a task row and its text, joining the sides that face each
 * other. Ends scrolled out of view stop at the edge they went past.
 */
export function todoLine(row: Box, rowView: Box | null, text: Box, textView: Box | null): TodoLine {
  const rowIsRight = row.left + row.right >= text.left + text.right;
  const clampY = (y: number, view: Box | null) =>
    view ? Math.min(Math.max(y, view.top + 4), view.bottom - 4) : y;
  const from = { x: rowIsRight ? row.left : row.right, y: clampY(centreY(row), rowView) };
  const to = { x: rowIsRight ? text.right : text.left, y: clampY(centreY(text), textView) };
  // Sideways scrolling inside a wide mail can put the text past the pane
  if (textView) to.x = Math.min(Math.max(to.x, textView.left + 4), textView.right - 4);
  // In a narrow window the list lies over the mail, so text can reach under it
  to.x = rowIsRight ? Math.min(to.x, from.x - 24) : Math.max(to.x, from.x + 24);
  const bend = Math.max(24, Math.abs(from.x - to.x) / 2) * (rowIsRight ? -1 : 1);
  return {
    from,
    to,
    path: `M ${from.x} ${from.y} C ${from.x + bend} ${from.y}, ${to.x - bend} ${to.y}, ${to.x} ${to.y}`,
    reachesText: to.y === centreY(text),
  };
}
