import { getDb } from "./connection";
import type { DbTask } from "./tasks";

/** One task and its copy in another todo app. */
export interface DbTaskSyncLink {
  app: string;
  task_id: string;
  remote_id: string;
  /** The list, project or file the copy is in. */
  container: string;
  /** JSON of the fields both sides agreed on last time. */
  snapshot: string;
  synced_at: number;
  /** Set by a trigger when the task is deleted here. */
  task_deleted: number;
}

/** A removed account's tasks are shown nowhere, so they are not sent either. */
const VISIBLE = "t.parent_id IS NULL AND (t.account_id IS NULL OR t.account_id IN (SELECT id FROM accounts))";

export async function getTaskSyncLinks(app: string): Promise<DbTaskSyncLink[]> {
  const db = await getDb();
  return db.select<DbTaskSyncLink[]>("SELECT * FROM task_sync_links WHERE app = $1", [app]);
}

/** Every open task, and the finished ones that already have a copy. */
export async function getTasksToSync(app: string): Promise<DbTask[]> {
  const db = await getDb();
  return db.select<DbTask[]>(
    `SELECT t.* FROM tasks t
     WHERE ${VISIBLE}
       AND (t.is_completed = 0 OR t.id IN (SELECT task_id FROM task_sync_links WHERE app = $1))
     ORDER BY t.sort_order ASC, t.created_at ASC`,
    [app],
  );
}

/** Whether anything changed here since the last sync, without asking the app. */
export async function hasUnsyncedTasks(app: string): Promise<boolean> {
  const db = await getDb();
  const rows = await db.select<{ pending: number }[]>(
    `SELECT EXISTS (
       SELECT 1 FROM tasks t LEFT JOIN task_sync_links l ON l.task_id = t.id AND l.app = $1
       WHERE ${VISIBLE}
         AND ((l.task_id IS NULL AND t.is_completed = 0) OR t.updated_at > l.synced_at)
     ) OR EXISTS (SELECT 1 FROM task_sync_links WHERE app = $1 AND task_deleted = 1) AS pending`,
    [app],
  );
  return rows[0]?.pending === 1;
}

export async function saveTaskSyncLink(link: {
  app: string;
  taskId: string;
  remoteId: string;
  container: string;
  snapshot: string;
}): Promise<void> {
  const db = await getDb();
  await db.execute(
    `INSERT OR REPLACE INTO task_sync_links (app, task_id, remote_id, container, snapshot, synced_at, task_deleted)
     VALUES ($1, $2, $3, $4, $5, unixepoch(), 0)`,
    [link.app, link.taskId, link.remoteId, link.container, link.snapshot],
  );
}

export async function deleteTaskSyncLink(app: string, taskId: string): Promise<void> {
  const db = await getDb();
  await db.execute("DELETE FROM task_sync_links WHERE app = $1 AND task_id = $2", [app, taskId]);
}
