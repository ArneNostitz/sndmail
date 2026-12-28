import { hourCycleOption } from "@/utils/date";

/**
 * When a task is due. `due_date` is unix seconds; `due_has_time` says how to
 * read it: 1 is that exact moment, 0 is the whole day, stored as its local
 * midnight. A whole-day task is not late until the day is over.
 */
export interface TaskDue {
  dueDate: number | null;
  dueHasTime: boolean;
}

export const NO_DUE: TaskDue = { dueDate: null, dueHasTime: false };

const pad = (n: number) => String(n).padStart(2, "0");
const toSeconds = (date: Date) => Math.floor(date.getTime() / 1000);
const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());

/** From a day (`2026-12-30`) and an optional time (`15:30`), both local. */
export function makeDue(day: string, time = ""): TaskDue {
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!date) return NO_DUE;
  const clock = /^(\d{1,2}):(\d{2})/.exec(time);
  const due = new Date(
    Number(date[1]), Number(date[2]) - 1, Number(date[3]),
    clock ? Number(clock[1]) : 0, clock ? Number(clock[2]) : 0,
  );
  return { dueDate: toSeconds(due), dueHasTime: clock !== null };
}

/** The values for a date and a time input. */
export function dueInputs({ dueDate, dueHasTime }: TaskDue): { day: string; time: string } {
  if (dueDate === null) return { day: "", time: "" };
  const d = new Date(dueDate * 1000);
  return {
    day: dayInput(d),
    time: dueHasTime ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : "",
  };
}

export function dayInput(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export type DueState = "overdue" | "soon" | "later";

export function dueState(dueDate: number, hasTime: boolean, now = new Date()): DueState {
  const due = new Date(dueDate * 1000);
  const end = hasTime
    ? due
    : new Date(due.getFullYear(), due.getMonth(), due.getDate() + 1);
  if (end <= now) return "overdue";
  return end.getTime() - now.getTime() <= 86_400_000 ? "soon" : "later";
}

/** Whole local days from today; negative once the day has passed. */
export function daysUntilDue(dueDate: number, now = new Date()): number {
  const day = startOfDay(new Date(dueDate * 1000)).getTime();
  // Rounded, because a day with a clock change is 23 or 25 hours long
  return Math.round((day - startOfDay(now).getTime()) / 86_400_000);
}

export function formatDue(dueDate: number, hasTime: boolean, now = new Date()): string {
  const date = new Date(dueDate * 1000);
  const days = daysUntilDue(dueDate, now);
  const time = hasTime
    ? `, ${date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", ...hourCycleOption() })}`
    : "";
  if (days < 0) return `${-days}d overdue`;
  if (days === 0) return `Today${time}`;
  if (days === 1) return `Tomorrow${time}`;
  if (days < 7) return `${date.toLocaleDateString(undefined, { weekday: "short" })}${time}`;
  return `${date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  })}${time}`;
}
