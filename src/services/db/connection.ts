import Database from "@tauri-apps/plugin-sql";

let db: Database | null = null;

export async function getDb(): Promise<Database> {
  if (!db) {
    db = await Database.load("sqlite:sndmail.db");
  }
  return db;
}

/**
 * Build a dynamic SQL UPDATE statement from a set of field updates.
 * Returns null if no fields to update.
 */
export function buildDynamicUpdate(
  table: string,
  idColumn: string,
  id: unknown,
  fields: [string, unknown][],
): { sql: string; params: unknown[] } | null {
  if (fields.length === 0) return null;

  const sets: string[] = [];
  const params: unknown[] = [];
  let idx = 1;

  for (const [column, value] of fields) {
    sets.push(`${column} = $${idx++}`);
    params.push(value);
  }

  params.push(id);
  return {
    sql: `UPDATE ${table} SET ${sets.join(", ")} WHERE ${idColumn} = $${idx}`,
    params,
  };
}

let writeQueue: Promise<void> = Promise.resolve();

/**
 * Run a group of writes without another such group interleaving with it.
 *
 * This is not a transaction. The SQL plugin runs every `execute()` on whichever
 * pooled connection is free, so BEGIN and COMMIT can land on different ones:
 * "no transaction is active", or an open transaction that keeps the database
 * locked. An error or a quit leaves the earlier writes in place, so callers
 * order them such that the next run repairs what is left.
 */
export async function withWriteLock(fn: (db: Database) => Promise<void>): Promise<void> {
  const prev = writeQueue;
  let resolve!: () => void;
  writeQueue = new Promise<void>((r) => {
    resolve = r;
  });

  try {
    await prev; // never rejects: every holder only resolves
    await fn(await getDb());
  } finally {
    resolve();
  }
}

/**
 * Execute a SELECT query and return the first result or null.
 */
export async function selectFirstBy<T>(
  query: string,
  params: unknown[] = [],
): Promise<T | null> {
  const db = await getDb();
  const rows = await db.select<T[]>(query, params);
  return rows[0] ?? null;
}

/**
 * Execute a COUNT(*) query and return whether any rows exist.
 */
export async function existsBy(
  query: string,
  params: unknown[] = [],
): Promise<boolean> {
  const db = await getDb();
  const rows = await db.select<{ count: number }[]>(query, params);
  return (rows[0]?.count ?? 0) > 0;
}

/**
 * Convert a boolean to SQLite integer (0 or 1).
 */
export function boolToInt(value: boolean | undefined | null): number {
  return value ? 1 : 0;
}
