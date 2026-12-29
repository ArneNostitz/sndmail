import { invoke } from "@tauri-apps/api/core";
import type { TaskPriority } from "@/services/db/tasks";
import { cleanFields, notesWithLink, notesWithoutLink } from "../fields";
import {
  CONTAINER_NAME,
  TaskSyncWaiting,
  type Due,
  type FieldName,
  type RemoteItem,
  type TaskApp,
  type TaskFields,
} from "../types";

/** What the Rust side hands over, for Reminders and Things alike. */
interface NativeItem {
  id: string;
  title: string;
  notes: string;
  due: Due | null;
  /** Reminders' scale: 0 none, 1 to 4 high, 5 medium, 6 to 9 low. */
  priority: number;
  completed: boolean;
  modifiedAt: number | null;
}

interface NativeList {
  container: string;
  fresh: boolean;
  items: NativeItem[];
}

/** The start of the error text Rust answers with when an app is closed. */
const WAITING = "waiting: ";
export const REMINDERS_DENIED = "sndMail is not allowed to use Reminders.";

const TO_NATIVE: Record<TaskPriority, number> = { urgent: 1, high: 1, medium: 5, low: 9, none: 0 };

function fromNative(priority: number): TaskPriority {
  if (priority === 0) return "none";
  return priority < 5 ? "high" : priority === 5 ? "medium" : "low";
}

async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    const message = String(error);
    if (message.startsWith(WAITING)) throw new TaskSyncWaiting(message.slice(WAITING.length));
    throw new Error(message);
  }
}

function toItem(item: NativeItem): RemoteItem {
  return {
    fields: {
      title: item.title,
      notes: notesWithoutLink(item.notes),
      due: item.due,
      priority: fromNative(item.priority),
      completed: item.completed,
    },
    modifiedAt: item.modifiedAt,
  };
}

function nativeApp(
  id: "reminders" | "things",
  keepsTime: boolean,
  project: (fields: TaskFields) => TaskFields,
): TaskApp {
  return {
    id,
    keepsTime,
    project: (fields) => project(cleanFields(fields)),
    async open(container, linkedIds, interactive) {
      const list = await call<NativeList>(`${id}_open`, {
        container, name: CONTAINER_NAME, linkedIds, interactive,
      });
      const save = (
        itemId: string | null,
        fields: TaskFields,
        changed: readonly FieldName[],
        emailLink: string | null,
      ) =>
        call<string>(`${id}_save`, {
          container: list.container,
          id: itemId,
          item: {
            title: fields.title,
            notes: notesWithLink(fields.notes, emailLink),
            due: fields.due,
            priority: TO_NATIVE[fields.priority],
            completed: fields.completed,
          },
          changed,
        });
      return {
        container: list.container,
        fresh: list.fresh,
        items: new Map(list.items.map((item) => [item.id, toItem(item)])),
        create: (fields, emailLink) => save(null, fields, ["title", "notes", "due", "priority"], emailLink),
        async update(itemId, fields, changed, emailLink) {
          await save(itemId, fields, [...changed], emailLink);
        },
        async remove(itemId) {
          await call(`${id}_delete`, { id: itemId });
        },
      };
    },
  };
}

/** A list in Apple Reminders, which iCloud carries to the user's phone. */
export const remindersApp = nativeApp("reminders", true, (fields) => ({
  ...fields,
  priority: fields.priority === "urgent" ? "high" : fields.priority,
}));

/** A project in Things. Its scripting has deadlines by day and no priorities. */
export const thingsApp = nativeApp("things", false, (fields) => ({
  ...fields,
  due: fields.due && { date: fields.due.date, time: null },
  priority: "none",
}));
