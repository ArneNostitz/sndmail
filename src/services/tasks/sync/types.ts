import type { TaskPriority } from "@/services/db/tasks";

/** The todo apps tasks can be kept in step with. */
export type TaskAppId = "reminders" | "todoist" | "things" | "obsidian";

/** The list, project or note sndMail keeps its tasks in, in every app. */
export const CONTAINER_NAME = "sndMail";

/**
 * A due date as a wall-clock value. Every app tells "that day" from "at that
 * moment", and none of them agree on an epoch or a zone.
 */
export interface Due {
  /** YYYY-MM-DD */
  date: string;
  /** HH:mm, or null for the whole day. */
  time: string | null;
}

/** The part of a task that travels between apps. */
export interface TaskFields {
  title: string;
  notes: string;
  due: Due | null;
  priority: TaskPriority;
  completed: boolean;
}

export const FIELD_NAMES = ["title", "notes", "due", "priority", "completed"] as const;
export type FieldName = (typeof FIELD_NAMES)[number];

export interface RemoteItem {
  fields: TaskFields;
  /** Unix seconds of the last change over there, when the app says. */
  modifiedAt: number | null;
}

/** One connection to an app for the length of one sync. */
export interface TaskSession {
  /** Identifies the list or file. Links made for another one are void. */
  container: string;
  /** True when the container was only just made, so every link is void. */
  fresh: boolean;
  items: Map<string, RemoteItem>;
  /** Returns the id the app gave the new item. */
  create(fields: TaskFields, emailLink: string | null): Promise<string>;
  update(
    id: string,
    fields: TaskFields,
    changed: ReadonlySet<FieldName>,
    emailLink: string | null,
  ): Promise<void>;
  remove(id: string): Promise<void>;
  /** Present when changes are only written at the end, all at once. */
  commit?(): Promise<void>;
}

export interface TaskApp {
  id: TaskAppId;
  /** False when the app can hold a day but not a time. */
  keepsTime: boolean;
  /** What is left of a task once the app has stored it. */
  project(fields: TaskFields): TaskFields;
  /**
   * @param linkedIds items a task is linked to and not known to be finished;
   *   an item missing from the result is taken to be deleted.
   * @param interactive the user asked for this sync, so prompts are fine.
   */
  open(container: string | null, linkedIds: string[], interactive: boolean): Promise<TaskSession>;
}

/** Nothing is wrong; the sync just cannot happen right now. */
export class TaskSyncWaiting extends Error {}

/** The other side changed between reading and writing; read again. */
export class TaskSyncStale extends Error {}
