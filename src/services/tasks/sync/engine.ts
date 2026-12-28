import {
  completeTask,
  insertTask,
  uncompleteTask,
  updateTask,
  type DbTask,
} from "@/services/db/tasks";
import {
  deleteTaskSyncLink,
  getTaskSyncLinks,
  getTasksToSync,
  saveTaskSyncLink,
} from "@/services/db/taskSync";
import { handleRecurringTaskCompletion } from "../taskManager";
import {
  changedFields,
  dueToDate,
  emailLinkFor,
  fieldsFromTask,
  mergeFields,
} from "./fields";
import type { FieldName, TaskApp, TaskFields } from "./types";

const toUnix = (date: Date) => Math.floor(date.getTime() / 1000);

async function applyToTask(
  task: DbTask,
  merged: TaskFields,
  changed: ReadonlySet<FieldName>,
  keepsTime: boolean,
): Promise<void> {
  const updates: Parameters<typeof updateTask>[1] = {};
  if (changed.has("title")) updates.title = merged.title;
  if (changed.has("notes")) updates.description = merged.notes || null;
  if (changed.has("priority")) updates.priority = merged.priority;
  if (changed.has("due")) {
    // An app without times moved the day; the time set here still stands
    const time = keepsTime ? merged.due?.time : fieldsFromTask(task).due?.time;
    const due = merged.due && { ...merged.due, time: time ?? null };
    updates.dueDate = due ? toUnix(dueToDate(due)) : null;
    updates.dueHasTime = !!due?.time;
  }
  if (Object.keys(updates).length > 0) await updateTask(task.id, updates);

  if (!changed.has("completed")) return;
  if (!merged.completed) await uncompleteTask(task.id);
  else if (task.recurrence_rule) await handleRecurringTaskCompletion(task.id);
  else await completeTask(task.id);
}

export interface SyncResult {
  container: string;
  /** Whether any task here was added or changed. */
  tasksChanged: boolean;
}

/**
 * Bring sndMail's tasks and one app's list in step, both ways.
 *
 * Tasks are the hub: with several apps on, each is synced against them in
 * turn. An item deleted over there finishes the task here rather than deleting
 * it, so a list wiped by accident takes nothing with it. A list that is gone
 * altogether is made again and filled from here.
 */
export async function syncTaskApp(
  app: TaskApp,
  knownContainer: string | null,
  interactive: boolean,
): Promise<SyncResult> {
  let links = await getTaskSyncLinks(app.id);
  const wanted = links
    .filter((link) => link.container === knownContainer)
    // A finished copy needs no looking up: reopening it puts it on the list
    .filter((link) => !(JSON.parse(link.snapshot) as TaskFields).completed)
    .map((link) => link.remote_id);
  const session = await app.open(knownContainer, wanted, interactive);

  for (const link of links) {
    if (session.fresh || link.container !== session.container) await deleteTaskSyncLink(app.id, link.task_id);
  }
  links = session.fresh ? [] : links.filter((link) => link.container === session.container);

  let tasksChanged = false;
  const unclaimed = new Map(session.items);
  for (const link of links) unclaimed.delete(link.remote_id);

  // When everything is written in one go at the end, a link must not claim
  // more than has been written
  const pending: (() => Promise<void>)[] = [];
  const afterWrite = async (write: () => Promise<void>) => {
    if (session.commit) pending.push(write);
    else await write();
  };
  const link = (taskId: string, remoteId: string, fields: TaskFields) =>
    afterWrite(() => saveTaskSyncLink({
      app: app.id, taskId, remoteId, container: session.container, snapshot: JSON.stringify(fields),
    }));
  const unlink = (taskId: string) => afterWrite(() => deleteTaskSyncLink(app.id, taskId));

  /** An item nobody owns that says the same as `fields`. */
  const claimTwin = (fields: TaskFields): string | null => {
    for (const [id, item] of unclaimed) {
      if (changedFields(app.project(item.fields), fields).size === 0) {
        unclaimed.delete(id);
        return id;
      }
    }
    return null;
  };

  const tasks = new Map((await getTasksToSync(app.id)).map((task) => [task.id, task]));
  const linked = new Set<string>();

  for (const row of links) {
    linked.add(row.task_id);
    const task = tasks.get(row.task_id);
    const base = JSON.parse(row.snapshot) as TaskFields;

    if (row.task_deleted) {
      if (session.items.has(row.remote_id)) await session.remove(row.remote_id);
      await unlink(row.task_id);
      continue;
    }
    // Still there but not shown, as with a removed account: leave both alone
    if (!task) continue;

    let remoteId = row.remote_id;
    let item = session.items.get(remoteId);
    if (!item) {
      // Apps hand out new ids after a full resync of their own
      const twin = claimTwin(base);
      if (twin) {
        remoteId = twin;
        item = session.items.get(twin)!;
      }
    }
    const local = app.project(fieldsFromTask(task));
    if (!item) {
      if (base.completed) {
        // Finished items age out of the lists; reopened here, it goes back
        if (!local.completed) {
          await unlink(task.id);
          linked.delete(task.id);
        }
        continue;
      }
      if (!local.completed) {
        await completeTask(task.id);
        tasksChanged = true;
      }
      await unlink(task.id);
      continue;
    }

    const remote = app.project(item.fields);
    const merged = mergeFields(base, local, remote, (item.modifiedAt ?? 0) > task.updated_at);
    const toRemote = changedFields(remote, merged);
    const toLocal = changedFields(local, merged);
    if (toRemote.size > 0) await session.update(remoteId, merged, toRemote, emailLinkFor(task));
    if (toLocal.size > 0) {
      await applyToTask(task, merged, toLocal, app.keepsTime);
      tasksChanged = true;
    }
    if (remoteId !== row.remote_id || changedFields(base, merged).size > 0 || task.updated_at >= row.synced_at) {
      await link(task.id, remoteId, merged);
    }
  }

  // Read again: finishing a repeating task above has made its next one
  for (const task of await getTasksToSync(app.id)) {
    if (linked.has(task.id) || task.is_completed) continue;
    const fields = app.project(fieldsFromTask(task));
    const id = claimTwin(fields) ?? await session.create(fields, emailLinkFor(task));
    await link(task.id, id, fields);
  }

  // What is left was added over there
  for (const [id, item] of unclaimed) {
    const fields = app.project(item.fields);
    if (fields.completed) continue;
    const taskId = await insertTask({
      accountId: null,
      title: fields.title,
      description: fields.notes || null,
      priority: fields.priority,
      dueDate: fields.due ? toUnix(dueToDate(fields.due)) : null,
      dueHasTime: !!fields.due?.time,
    });
    tasksChanged = true;
    await link(taskId, id, fields);
  }

  await session.commit?.();
  for (const write of pending) await write();
  return { container: session.container, tasksChanged };
}
