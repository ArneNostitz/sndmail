import { getDb } from "./connection";

export type TaskPriority = "none" | "low" | "medium" | "high" | "urgent";

export interface DbTask {
  id: string;
  account_id: string | null;
  title: string;
  description: string | null;
  priority: TaskPriority;
  is_completed: number;
  completed_at: number | null;
  due_date: number | null;
  /** 1: due at that moment. 0: any time that day. See services/tasks/taskDue.ts */
  due_has_time: number;
  /** "task" or "reminder" — a follow-up that grew a bell. */
  kind: TaskKind;
  parent_id: string | null;
  thread_id: string | null;
  thread_account_id: string | null;
  /** The message whose text the task was made from, when it was. */
  source_message_id: string | null;
  /** That text, as the JSON of a `TextAnchor`. */
  source_anchor: string | null;
  sort_order: number;
  recurrence_rule: string | null;
  next_recurrence_at: number | null;
  tags_json: string;
  created_at: number;
  updated_at: number;
}

export interface DbTaskTag {
  tag: string;
  account_id: string | null;
  color: string | null;
  sort_order: number;
  created_at: number;
}

export async function getTasksForAccount(
  accountId: string | null,
  includeCompleted = false,
): Promise<DbTask[]> {
  const db = await getDb();
  if (includeCompleted) {
    return db.select<DbTask[]>(
      `SELECT * FROM tasks WHERE (account_id = $1 OR account_id IS NULL) AND parent_id IS NULL
       ORDER BY is_completed ASC, sort_order ASC, created_at DESC`,
      [accountId],
    );
  }
  return db.select<DbTask[]>(
    `SELECT * FROM tasks WHERE (account_id = $1 OR account_id IS NULL) AND parent_id IS NULL AND is_completed = 0
     ORDER BY sort_order ASC, created_at DESC`,
    [accountId],
  );
}

/**
 * Which of the given threads have at least one open task linked to them.
 * Used to show the task marker in the email list.
 */
export async function getTaskThreadIds(
  accountIds: string[],
  threadIds: string[],
): Promise<Set<string>> {
  if (accountIds.length === 0 || threadIds.length === 0) return new Set();
  const db = await getDb();
  const accountPlaceholders = accountIds.map((_, i) => `$${i + 1}`).join(",");
  const threadPlaceholders = threadIds
    .map((_, i) => `$${accountIds.length + i + 1}`)
    .join(",");
  const rows = await db.select<{ thread_id: string }[]>(
    `SELECT DISTINCT thread_id FROM tasks
     WHERE is_completed = 0 AND thread_id IS NOT NULL
       AND thread_account_id IN (${accountPlaceholders})
       AND thread_id IN (${threadPlaceholders})`,
    [...accountIds, ...threadIds],
  );
  return new Set(rows.map((r) => r.thread_id));
}

export async function getTaskById(id: string): Promise<DbTask | null> {
  const db = await getDb();
  const rows = await db.select<DbTask[]>(
    "SELECT * FROM tasks WHERE id = $1",
    [id],
  );
  return rows[0] ?? null;
}

export async function getTasksForThread(
  accountId: string,
  threadId: string,
): Promise<DbTask[]> {
  const db = await getDb();
  return db.select<DbTask[]>(
    `SELECT * FROM tasks WHERE thread_account_id = $1 AND thread_id = $2
     ORDER BY is_completed ASC, sort_order ASC, created_at DESC`,
    [accountId, threadId],
  );
}

/** Tasks of a conversation that spans several threads, as a merged one does. */
export async function getTasksForThreads(
  accountId: string,
  threadIds: string[],
): Promise<DbTask[]> {
  if (threadIds.length === 0) return [];
  const db = await getDb();
  const placeholders = threadIds.map((_, i) => `$${i + 2}`).join(", ");
  return db.select<DbTask[]>(
    `SELECT * FROM tasks WHERE thread_account_id = $1 AND thread_id IN (${placeholders})
     ORDER BY is_completed ASC, sort_order ASC, created_at DESC`,
    [accountId, ...threadIds],
  );
}

export async function getSubtasks(parentId: string): Promise<DbTask[]> {
  const db = await getDb();
  return db.select<DbTask[]>(
    "SELECT * FROM tasks WHERE parent_id = $1 ORDER BY sort_order ASC, created_at ASC",
    [parentId],
  );
}

export type TaskKind = "task" | "reminder";

export async function insertTask(task: {
  id?: string;
  accountId: string | null;
  title: string;
  description?: string | null;
  priority?: TaskPriority;
  dueDate?: number | null;
  /** False for a whole day, `dueDate` then being its local midnight. */
  dueHasTime?: boolean;
  parentId?: string | null;
  threadId?: string | null;
  threadAccountId?: string | null;
  sourceMessageId?: string | null;
  sourceAnchor?: string | null;
  sortOrder?: number;
  recurrenceRule?: string | null;
  tagsJson?: string;
  kind?: TaskKind;
}): Promise<string> {
  const db = await getDb();
  const id = task.id ?? crypto.randomUUID();
  await db.execute(
    `INSERT INTO tasks (id, account_id, title, description, priority, due_date, parent_id, thread_id, thread_account_id, sort_order, recurrence_rule, tags_json, kind, source_message_id, source_anchor, due_has_time)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
    [
      id,
      task.accountId,
      task.title,
      task.description ?? null,
      task.priority ?? "none",
      task.dueDate ?? null,
      task.parentId ?? null,
      task.threadId ?? null,
      task.threadAccountId ?? null,
      task.sortOrder ?? 0,
      task.recurrenceRule ?? null,
      task.tagsJson ?? "[]",
      task.kind ?? "task",
      task.sourceMessageId ?? null,
      task.sourceAnchor ?? null,
      task.dueDate && (task.dueHasTime ?? true) ? 1 : 0,
    ],
  );
  return id;
}

export async function updateTask(
  id: string,
  updates: {
    title?: string;
    description?: string | null;
    priority?: TaskPriority;
    dueDate?: number | null;
    dueHasTime?: boolean;
    sortOrder?: number;
    recurrenceRule?: string | null;
    nextRecurrenceAt?: number | null;
    tagsJson?: string;
  },
): Promise<void> {
  const db = await getDb();
  const sets: string[] = ["updated_at = unixepoch()"];
  const params: unknown[] = [];
  let idx = 1;

  if (updates.title !== undefined) {
    sets.push(`title = $${idx++}`);
    params.push(updates.title);
  }
  if (updates.description !== undefined) {
    sets.push(`description = $${idx++}`);
    params.push(updates.description);
  }
  if (updates.priority !== undefined) {
    sets.push(`priority = $${idx++}`);
    params.push(updates.priority);
  }
  if (updates.dueDate !== undefined) {
    sets.push(`due_date = $${idx++}`);
    params.push(updates.dueDate);
  }
  if (updates.dueHasTime !== undefined) {
    sets.push(`due_has_time = $${idx++}`);
    params.push(updates.dueHasTime ? 1 : 0);
  }
  if (updates.sortOrder !== undefined) {
    sets.push(`sort_order = $${idx++}`);
    params.push(updates.sortOrder);
  }
  if (updates.recurrenceRule !== undefined) {
    sets.push(`recurrence_rule = $${idx++}`);
    params.push(updates.recurrenceRule);
  }
  if (updates.nextRecurrenceAt !== undefined) {
    sets.push(`next_recurrence_at = $${idx++}`);
    params.push(updates.nextRecurrenceAt);
  }
  if (updates.tagsJson !== undefined) {
    sets.push(`tags_json = $${idx++}`);
    params.push(updates.tagsJson);
  }

  params.push(id);
  await db.execute(
    `UPDATE tasks SET ${sets.join(", ")} WHERE id = $${idx}`,
    params,
  );
}

export async function deleteTask(id: string): Promise<void> {
  const db = await getDb();
  await db.execute("DELETE FROM tasks WHERE id = $1", [id]);
}

export async function completeTask(id: string): Promise<void> {
  const db = await getDb();
  await db.execute(
    "UPDATE tasks SET is_completed = 1, completed_at = unixepoch(), updated_at = unixepoch() WHERE id = $1",
    [id],
  );
}

export async function uncompleteTask(id: string): Promise<void> {
  const db = await getDb();
  await db.execute(
    "UPDATE tasks SET is_completed = 0, completed_at = NULL, updated_at = unixepoch() WHERE id = $1",
    [id],
  );
}

export async function reorderTasks(
  taskIds: string[],
): Promise<void> {
  const db = await getDb();
  for (let i = 0; i < taskIds.length; i++) {
    await db.execute(
      "UPDATE tasks SET sort_order = $1, updated_at = unixepoch() WHERE id = $2",
      [i, taskIds[i]],
    );
  }
}

export async function getIncompleteTaskCount(
  accountId: string | null,
): Promise<number> {
  const db = await getDb();
  const rows = await db.select<{ count: number }[]>(
    "SELECT COUNT(*) as count FROM tasks WHERE (account_id = $1 OR account_id IS NULL) AND is_completed = 0",
    [accountId],
  );
  return rows[0]?.count ?? 0;
}

export async function getTaskTags(
  accountId: string | null,
): Promise<DbTaskTag[]> {
  const db = await getDb();
  return db.select<DbTaskTag[]>(
    "SELECT * FROM task_tags WHERE account_id = $1 OR account_id IS NULL ORDER BY sort_order ASC",
    [accountId],
  );
}

export async function upsertTaskTag(
  tag: string,
  accountId: string | null,
  color?: string | null,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    `INSERT INTO task_tags (tag, account_id, color)
     VALUES ($1, $2, $3)
     ON CONFLICT(tag, account_id) DO UPDATE SET color = $3`,
    [tag, accountId, color ?? null],
  );
}

export async function deleteTaskTag(
  tag: string,
  accountId: string | null,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    "DELETE FROM task_tags WHERE tag = $1 AND account_id = $2",
    [tag, accountId],
  );
}

/**
 * Tasks across several mailboxes, for the unified list.
 *
 * The page is not scoped to one account the way a label is: a task belongs to
 * the person, not the mailbox, and scoping it to the active account hid every
 * task made in another one.
 */
export async function getTasksForAccounts(
  accountIds: string[],
  includeCompleted = false,
): Promise<DbTask[]> {
  const db = await getDb();
  if (accountIds.length === 0) {
    return db.select<DbTask[]>(
      `SELECT * FROM tasks WHERE account_id IS NULL AND parent_id IS NULL
         ${includeCompleted ? "" : "AND is_completed = 0"}
       ORDER BY is_completed ASC, sort_order ASC, created_at DESC`,
    );
  }
  const placeholders = accountIds.map((_, i) => `$${i + 1}`).join(", ");
  return db.select<DbTask[]>(
    `SELECT * FROM tasks
     WHERE (account_id IN (${placeholders}) OR account_id IS NULL) AND parent_id IS NULL
       ${includeCompleted ? "" : "AND is_completed = 0"}
     ORDER BY is_completed ASC, sort_order ASC, created_at DESC`,
    accountIds,
  );
}

/** Outstanding tasks across several mailboxes, for the sidebar badge. */
export async function getIncompleteTaskCountForAccounts(
  accountIds: string[],
): Promise<number> {
  const db = await getDb();
  if (accountIds.length === 0) return 0;
  const placeholders = accountIds.map((_, i) => `$${i + 1}`).join(", ");
  const rows = await db.select<{ count: number }[]>(
    `SELECT COUNT(*) AS count FROM tasks
     WHERE (account_id IN (${placeholders}) OR account_id IS NULL)
       AND parent_id IS NULL AND is_completed = 0`,
    accountIds,
  );
  return rows[0]?.count ?? 0;
}

/**
 * The reminder task standing for a thread's follow-up, if there is one.
 *
 * "Remind me if no reply" and "add a task" were two features doing the same
 * job with separate storage. A reminder is now a task carrying kind
 * "reminder", so it shares the list, due dates, completion and search — and
 * the mail list can still mark it with a bell rather than a checkbox.
 */
export async function getReminderTaskForThread(
  accountId: string,
  threadId: string,
): Promise<DbTask | null> {
  const db = await getDb();
  const rows = await db.select<DbTask[]>(
    `SELECT * FROM tasks
     WHERE thread_account_id = $1 AND thread_id = $2 AND kind = 'reminder' AND is_completed = 0
     ORDER BY created_at DESC LIMIT 1`,
    [accountId, threadId],
  );
  return rows[0] ?? null;
}

/** Thread ids carrying an open reminder, for the bell in the mail list. */
export async function getReminderThreadIds(
  accountIds: string[],
): Promise<Set<string>> {
  if (accountIds.length === 0) return new Set();
  const db = await getDb();
  const placeholders = accountIds.map((_, i) => `$${i + 1}`).join(", ");
  const rows = await db.select<{ thread_id: string }[]>(
    `SELECT DISTINCT thread_id FROM tasks
     WHERE thread_account_id IN (${placeholders})
       AND kind = 'reminder' AND is_completed = 0 AND thread_id IS NOT NULL`,
    accountIds,
  );
  return new Set(rows.map((r) => r.thread_id));
}
