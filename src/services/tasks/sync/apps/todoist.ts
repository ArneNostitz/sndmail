import type { TaskPriority } from "@/services/db/tasks";
import { getSecureSetting } from "@/services/db/settings";
import { makeDue } from "../../taskDue";
import { cleanFields, dueFromDate, notesWithLink, notesWithoutLink } from "../fields";
import {
  CONTAINER_NAME,
  TaskSyncWaiting,
  type Due,
  type RemoteItem,
  type TaskApp,
  type TaskFields,
} from "../types";

export const TODOIST_TOKEN_SETTING = "task_sync_todoist_token";

const API = "https://api.todoist.com/api/v1";
/** Todoist cuts a title at 500 characters and refuses longer ones. */
const MAX_TITLE = 500;

/** Todoist counts the other way round, and 1 is a task with no priority. */
const TO_TODOIST: Record<TaskPriority, number> = { urgent: 4, high: 3, medium: 2, low: 1, none: 1 };
const FROM_TODOIST: Record<number, TaskPriority> = { 4: "urgent", 3: "high", 2: "medium", 1: "none" };

interface TodoistDue {
  date: string;
  datetime?: string | null;
}

interface TodoistTask {
  id: string;
  content: string;
  description: string;
  parent_id: string | null;
  priority: number;
  checked: boolean;
  is_deleted: boolean;
  updated_at: string | null;
  due: TodoistDue | null;
}

interface Page<T> {
  results: T[];
  next_cursor: string | null;
}

class TodoistError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function client(token: string) {
  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${API}/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status === 401 || response.status === 403) {
      throw new TodoistError("Todoist did not accept the API token.", response.status);
    }
    if (response.status === 429) throw new TaskSyncWaiting("Todoist asked for a pause.");
    if (!response.ok) throw new TodoistError(`Todoist answered with error ${response.status}.`, response.status);
    const text = await response.text();
    return (text ? JSON.parse(text) : null) as T;
  }
  async function all<T>(path: string, query: Record<string, string> = {}): Promise<T[]> {
    const results: T[] = [];
    let cursor: string | null = null;
    do {
      const params: URLSearchParams = new URLSearchParams({ ...query, limit: "200", ...(cursor ? { cursor } : {}) });
      const page: Page<T> = await request<Page<T>>("GET", `${path}?${params}`);
      results.push(...page.results);
      cursor = page.next_cursor;
    } while (cursor);
    return results;
  }
  return { request, all };
}

function parseDue(due: TodoistDue | null): Due | null {
  if (!due) return null;
  const value = due.datetime ?? due.date;
  if (!value.includes("T")) return { date: value.slice(0, 10), time: null };
  // Without a zone the time is meant wherever the user is, which is how
  // JavaScript reads it too
  return dueFromDate(new Date(value));
}

function toItem(task: TodoistTask): RemoteItem {
  return {
    fields: {
      title: task.content,
      notes: notesWithoutLink(task.description),
      due: parseDue(task.due),
      priority: FROM_TODOIST[task.priority] ?? "none",
      completed: task.checked,
    },
    modifiedAt: task.updated_at ? Math.floor(Date.parse(task.updated_at) / 1000) : null,
  };
}

function dueBody(due: Due | null): Record<string, string> {
  if (!due) return { due_string: "no date" };
  if (!due.time) return { due_date: due.date };
  return { due_datetime: new Date(makeDue(due.date, due.time).dueDate! * 1000).toISOString().replace(/\.\d+Z$/, "Z") };
}

/** Tasks as a Todoist project, through the user's own API token. */
export const todoistApp: TaskApp = {
  id: "todoist",
  keepsTime: true,

  project(fields: TaskFields) {
    const clean = cleanFields(fields);
    return {
      ...clean,
      title: clean.title.slice(0, MAX_TITLE).trim(),
      priority: clean.priority === "low" ? "none" : clean.priority,
    };
  },

  async open(container, linkedIds) {
    const token = await getSecureSetting(TODOIST_TOKEN_SETTING);
    if (!token) throw new TaskSyncWaiting("Add your API token.");
    const { request, all } = client(token);

    const projects = await all<{ id: string; name: string }>("projects");
    let project = projects.find((p) => p.id === container) ?? projects.find((p) => p.name === CONTAINER_NAME);
    const fresh = !project;
    project ??= await request<{ id: string; name: string }>("POST", "projects", { name: CONTAINER_NAME });

    const items = new Map<string, RemoteItem>();
    if (!fresh) {
      for (const task of await all<TodoistTask>("tasks", { project_id: project.id })) {
        if (task.parent_id === null || linkedIds.includes(task.id)) items.set(task.id, toItem(task));
      }
      // The list holds open tasks only: one that left it was finished, moved
      // to another project, or deleted
      if (project.id === container) {
        for (const id of linkedIds) {
          if (items.has(id)) continue;
          try {
            const task = await request<TodoistTask>("GET", `tasks/${encodeURIComponent(id)}`);
            if (!task.is_deleted) items.set(id, toItem(task));
          } catch (error) {
            if (!(error instanceof TodoistError && error.status === 404)) throw error;
          }
        }
      }
    }

    const setDone = (id: string, done: boolean) =>
      request("POST", `tasks/${encodeURIComponent(id)}/${done ? "close" : "reopen"}`);

    return {
      container: project.id,
      fresh,
      items,
      async create(fields, emailLink) {
        const task = await request<TodoistTask>("POST", "tasks", {
          project_id: project.id,
          content: fields.title,
          description: notesWithLink(fields.notes, emailLink),
          priority: TO_TODOIST[fields.priority],
          ...(fields.due ? dueBody(fields.due) : {}),
        });
        return task.id;
      },
      async update(id, fields, changed, emailLink) {
        // A finished task cannot be edited, so it opens first and closes last
        if (changed.has("completed") && !fields.completed) await setDone(id, false);
        const body = {
          ...(changed.has("title") ? { content: fields.title } : {}),
          ...(changed.has("notes") ? { description: notesWithLink(fields.notes, emailLink) } : {}),
          ...(changed.has("priority") ? { priority: TO_TODOIST[fields.priority] } : {}),
          ...(changed.has("due") ? dueBody(fields.due) : {}),
        };
        if (Object.keys(body).length > 0) await request("POST", `tasks/${encodeURIComponent(id)}`, body);
        if (changed.has("completed") && fields.completed) await setDone(id, true);
      },
      async remove(id) {
        await request("DELETE", `tasks/${encodeURIComponent(id)}`);
      },
    };
  },
};
