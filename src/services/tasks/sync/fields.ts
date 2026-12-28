import type { DbTask } from "@/services/db/tasks";
import { createMailLink } from "@/utils/mailLink";
import { dayInput, dueInputs } from "../taskDue";
import { FIELD_NAMES, type Due, type FieldName, type TaskFields } from "./types";

export function dueFromDate(date: Date): Due {
  const { day, time } = dueInputs({ dueDate: Math.floor(date.getTime() / 1000), dueHasTime: true });
  return { date: day, time };
}

const HALF_DAY = 12 * 60 * 60;

function dueFromTask(task: DbTask): Due | null {
  if (task.due_date === null) return null;
  if (task.due_has_time) return dueFromDate(new Date(task.due_date * 1000));
  // A whole day is stored as midnight where it was set. Its noon is still the
  // same day after a trip to another time zone, so the day is not moved in
  // every other app because the user travelled.
  return { date: dayInput(new Date((task.due_date + HALF_DAY) * 1000)), time: null };
}

function cleanNotes(notes: string): string {
  return notes.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim();
}

/** The differences no app keeps apart, taken out. */
export function cleanFields(fields: TaskFields): TaskFields {
  return {
    ...fields,
    title: fields.title.replace(/\s+/g, " ").trim() || "Untitled",
    notes: cleanNotes(fields.notes),
  };
}

export function fieldsFromTask(task: DbTask): TaskFields {
  return cleanFields({
    title: task.title,
    notes: task.description ?? "",
    due: dueFromTask(task),
    priority: task.priority,
    completed: task.is_completed === 1,
  });
}

export function sameField(name: FieldName, a: TaskFields, b: TaskFields): boolean {
  if (name !== "due") return a[name] === b[name];
  return a.due?.date === b.due?.date && (a.due?.time ?? null) === (b.due?.time ?? null);
}

export function changedFields(from: TaskFields, to: TaskFields): Set<FieldName> {
  return new Set(FIELD_NAMES.filter((name) => !sameField(name, from, to)));
}

/**
 * Bring two sides together, given what both looked like last time. A field
 * changed on one side only takes that change; one changed on both takes the
 * newer side's.
 */
export function mergeFields(
  base: TaskFields,
  local: TaskFields,
  remote: TaskFields,
  remoteIsNewer: boolean,
): TaskFields {
  const merged = { ...local };
  for (const name of FIELD_NAMES) {
    if (sameField(name, base, remote)) continue;
    if (!sameField(name, base, local) && !remoteIsNewer) continue;
    Object.assign(merged, { [name]: remote[name] });
  }
  return merged;
}

/** The link back to the email a task came from. Ids only, never mail content. */
export function emailLinkFor(task: DbTask): string | null {
  if (!task.thread_id || !task.thread_account_id) return null;
  try {
    return createMailLink({
      accountId: task.thread_account_id,
      threadId: task.thread_id,
      ...(task.source_message_id ? { messageId: task.source_message_id } : {}),
    });
  } catch {
    return null;
  }
}

const LINK_LINE = /^(?:\[[^\]]*\]\()?sndmail:\/\/open\?\S+$/;

/** Notes as another app shows them, with the way back to the email below. */
export function notesWithLink(notes: string, link: string | null): string {
  return [notes, link].filter(Boolean).join("\n\n");
}

/** The user's own notes again, without the line `notesWithLink` added. */
export function notesWithoutLink(notes: string): string {
  return cleanNotes(cleanNotes(notes).split("\n").filter((line) => !LINK_LINE.test(line.trim())).join("\n"));
}
