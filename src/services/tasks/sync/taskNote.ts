import type { TaskPriority } from "@/services/db/tasks";
import type { Due, TaskFields } from "./types";
import { notesWithLink, notesWithoutLink } from "./fields";

/**
 * A Markdown note of tasks, in the line format of Obsidian's Tasks plugin:
 *
 *   - [ ] Call Anna ⏰ 2026-12-28 18:00 🔼 📅 2026-12-28 ^snd-1a2b3c4d
 *     > a line of notes
 *
 * The plugin reads its fields from the end of the line and has no time of day,
 * so the time goes on ⏰ before them, where the Reminder plugin looks for it.
 * The block id at the end is what a task is recognised by; it is hidden in
 * reading view. Everything that is not a task line is left exactly as it is.
 */

const PRIORITY_MARKS: [TaskPriority, string][] = [
  ["urgent", "🔺"],
  ["high", "⏫"],
  ["medium", "🔼"],
  ["low", "🔽"],
];

const TASK_LINE = /^([-*+]) \[(.)\] (.*)$/;
const NOTE_LINE = /^\s+> ?(.*)$/;
const BLOCK_ID = /\s+\^([A-Za-z0-9-]+)\s*$/;
const DATE = String.raw`\d{4}-\d{2}-\d{2}`;
const DUE = new RegExp(String.raw`\s*📅\uFE0F? *(${DATE})(?: (\d{1,2}:\d{2}))?$`, "u");
const TIME = new RegExp(String.raw`\s*⏰\uFE0F? *(?:(${DATE}) )?(\d{1,2}:\d{2})$`, "u");
const DONE = new RegExp(String.raw`\s*✅\uFE0F? *(${DATE})$`, "u");
const PRIORITY = /\s*(🔺|⏫|🔼|🔽|⏬)\uFE0F?$/u;
/** Fields of the Tasks plugin sndMail has no use for, kept as they are. */
const OTHER = new RegExp(
  String.raw`\s*((?:[➕⏳🛫❌]\uFE0F? *${DATE}|🔁\uFE0F? *[A-Za-z0-9, !]+|(?:🆔|⛔|🏁)\uFE0F? *[\w, -]+))$`,
  "u",
);

interface ParsedLine {
  bullet: string;
  title: string;
  due: Due | null;
  priority: TaskPriority;
  completed: boolean;
  /** The character in the box, which themes give meanings of their own. */
  mark: string;
  doneOn: string | null;
  other: string[];
  id: string | null;
}

/** Done or cancelled; either way nothing is left to do. */
const isDone = (mark: string) => "xX-".includes(mark);

function parseLine(line: string): ParsedLine | null {
  const match = TASK_LINE.exec(line);
  if (!match) return null;
  let rest = match[3]!;
  const id = BLOCK_ID.exec(rest)?.[1] ?? null;
  rest = rest.replace(BLOCK_ID, "").trimEnd();

  let day: string | null = null;
  let time: string | null = null;
  let timeDay: string | null = null;
  let priority: TaskPriority = "none";
  let doneOn: string | null = null;
  const other: string[] = [];
  const take = (pattern: RegExp): RegExpExecArray | null => {
    const found = pattern.exec(rest);
    if (found) rest = rest.slice(0, found.index).trimEnd();
    return found;
  };
  for (;;) {
    let found: RegExpExecArray | null;
    if ((found = take(DUE))) {
      day ??= found[1]!;
      time ??= found[2] ?? null;
    } else if ((found = take(TIME))) {
      timeDay ??= found[1] ?? null;
      time ??= found[2]!;
    } else if ((found = take(DONE))) {
      doneOn ??= found[1]!;
    } else if ((found = take(PRIORITY))) {
      priority = PRIORITY_MARKS.find(([, mark]) => mark === found![1])?.[0] ?? "low";
    } else if ((found = take(OTHER))) {
      other.unshift(found[1]!);
    } else break;
  }
  const date = day ?? timeDay;
  return {
    bullet: match[1]!,
    title: rest,
    due: date ? { date, time: time && time.padStart(5, "0") } : null,
    priority,
    completed: isDone(match[2]!),
    mark: match[2]!,
    doneOn,
    other,
    id,
  };
}

type LineFields = Omit<TaskFields, "notes"> & Partial<ParsedLine> & { id: string };

function formatLine(task: LineFields, today: string): string {
  const { due } = task;
  const mark = task.mark && isDone(task.mark) === task.completed ? task.mark : task.completed ? "x" : " ";
  return [
    `${task.bullet ?? "-"} [${mark}] ${task.title}`,
    due?.time && `⏰ ${due.date} ${due.time}`,
    ...(task.other ?? []),
    PRIORITY_MARKS.find(([priority]) => priority === task.priority)?.[1],
    due && `📅 ${due.date}`,
    task.completed && `✅ ${task.doneOn ?? today}`,
    `^${task.id}`,
  ].filter(Boolean).join(" ");
}

/** A task as it comes back from a line of the note. */
export function projectNoteFields(fields: TaskFields): TaskFields {
  const line = parseLine(formatLine({ ...fields, id: "x" }, "2000-01-01"))!;
  return {
    title: line.title || fields.title,
    notes: fields.notes,
    due: line.due,
    priority: line.priority,
    completed: line.completed,
  };
}

const newId = () => `snd-${crypto.randomUUID().slice(0, 8)}`;

export class TaskNote {
  private lines: string[];

  constructor(content: string) {
    this.lines = content.split("\n");
  }

  toString(): string {
    return this.lines.join("\n");
  }

  /** The tasks in the note. Open ones without an id are given one. */
  read(): Map<string, TaskFields> {
    const tasks = new Map<string, TaskFields>();
    for (let i = 0; i < this.lines.length; i++) {
      const line = this.lines[i]!.replace(/\r$/, "");
      const task = parseLine(line);
      if (!task || !task.title) continue;
      let { id } = task;
      // A copied line brings its id along; the first one keeps it
      if (id === null || tasks.has(id)) {
        if (task.completed) continue;
        id = newId();
        this.lines[i] = `${line.replace(BLOCK_ID, "").trimEnd()} ^${id}`;
      }
      tasks.set(id, {
        title: task.title,
        notes: notesWithoutLink(this.notesAt(i).join("\n")),
        due: task.due,
        priority: task.priority,
        completed: task.completed,
      });
    }
    return tasks;
  }

  add(fields: TaskFields, emailLink: string | null, today: string): string {
    const id = newId();
    const block = [
      formatLine({ ...fields, id }, today),
      ...this.formatNotes(fields.notes, emailLink),
    ];
    // After the last line with something on it, keeping a final newline
    let end = this.lines.length;
    while (end > 0 && !this.lines[end - 1]!.trim()) end--;
    const last = this.lines[end - 1];
    const joinsList = last !== undefined && (TASK_LINE.test(last) || NOTE_LINE.test(last));
    this.lines.splice(end, this.lines.length - end, ...(end > 0 && !joinsList ? [""] : []), ...block, "");
    return id;
  }

  update(id: string, fields: TaskFields, notesChanged: boolean, emailLink: string | null, today: string): void {
    const at = this.find(id);
    if (at < 0) return;
    const before = parseLine(this.lines[at]!.replace(/\r$/, ""))!;
    this.lines[at] = formatLine({ ...before, ...fields, id }, today);
    if (notesChanged) {
      this.lines.splice(at + 1, this.notesAt(at).length, ...this.formatNotes(fields.notes, emailLink));
    }
  }

  remove(id: string): void {
    const at = this.find(id);
    if (at >= 0) this.lines.splice(at, 1 + this.notesAt(at).length);
  }

  private find(id: string): number {
    return this.lines.findIndex((line) => parseLine(line.replace(/\r$/, ""))?.id === id);
  }

  private notesAt(task: number): string[] {
    const notes: string[] = [];
    for (let i = task + 1; i < this.lines.length; i++) {
      const match = NOTE_LINE.exec(this.lines[i]!.replace(/\r$/, ""));
      if (!match) break;
      notes.push(match[1]!);
    }
    return notes;
  }

  private formatNotes(notes: string, emailLink: string | null): string[] {
    const text = notesWithLink(notes, emailLink && `[Open email](${emailLink})`);
    return text ? text.split("\n").map((line) => `  > ${line}`.trimEnd()) : [];
  }
}
