import { getDb } from "./connection";

export interface PendingOperation {
  id: string;
  account_id: string;
  operation_type: string;
  resource_id: string;
  params: string;
  status: string;
  retry_count: number;
  max_retries: number;
  next_retry_at: number | null;
  created_at: number;
  error_message: string | null;
}

export async function enqueuePendingOperation(
  accountId: string,
  operationType: string,
  resourceId: string,
  params: Record<string, unknown>,
  /** Unix seconds; the queue leaves it alone until then */
  notBefore: number | null = null,
): Promise<string> {
  const db = await getDb();
  const id = crypto.randomUUID();
  await db.execute(
    `INSERT INTO pending_operations (id, account_id, operation_type, resource_id, params, next_retry_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, accountId, operationType, resourceId, JSON.stringify(params), notBefore],
  );
  return id;
}

export async function getPendingOperations(
  accountId?: string,
  limit = 50,
): Promise<PendingOperation[]> {
  const db = await getDb();
  const now = Math.floor(Date.now() / 1000);
  if (accountId) {
    return db.select<PendingOperation[]>(
      `SELECT * FROM pending_operations
       WHERE account_id = $1 AND status = 'pending'
         AND (next_retry_at IS NULL OR next_retry_at <= $2)
       ORDER BY created_at ASC, rowid ASC LIMIT $3`,
      [accountId, now, limit],
    );
  }
  return db.select<PendingOperation[]>(
    `SELECT * FROM pending_operations
     WHERE status = 'pending'
       AND (next_retry_at IS NULL OR next_retry_at <= $1)
     ORDER BY created_at ASC, rowid ASC LIMIT $2`,
    [now, limit],
  );
}

export async function updateOperationStatus(
  id: string,
  status: string,
  errorMessage?: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    `UPDATE pending_operations SET status = $1, error_message = $2 WHERE id = $3`,
    [status, errorMessage ?? null, id],
  );
}

/** Take a waiting operation out of the queue. False when it is no longer there. */
export async function takeOperation(id: string): Promise<boolean> {
  const db = await getDb();
  const result = await db.execute(
    "DELETE FROM pending_operations WHERE id = $1 AND status = 'pending'",
    [id],
  );
  return result.rowsAffected === 1;
}

export async function deleteOperation(id: string): Promise<void> {
  const db = await getDb();
  await db.execute(`DELETE FROM pending_operations WHERE id = $1`, [id]);
}

/** Changes of where a conversation is: these must reach the server in order. */
const MOVES = `('archive', 'trash', 'permanentDelete', 'spam', 'moveToFolder',
  'addLabel', 'removeLabel', 'snooze', 'unsnooze')`;

/**
 * Take an operation for execution. False when another run already has it, or
 * has finished with it since the caller read its list, or when an earlier move
 * of the same conversation has not got through yet: that one, retried later,
 * would undo this one.
 *
 * @param early do not wait for `next_retry_at`
 */
export async function claimOperation(id: string, early = false): Promise<boolean> {
  const db = await getDb();
  const result = await db.execute(
    `UPDATE pending_operations SET status = 'executing', error_message = NULL
     WHERE id = $1 AND status = 'pending' AND (next_retry_at IS NULL OR next_retry_at <= $2)
       AND NOT (operation_type IN ${MOVES} AND EXISTS (
         SELECT 1 FROM pending_operations earlier
         WHERE earlier.account_id = pending_operations.account_id
           AND earlier.resource_id = pending_operations.resource_id
           AND earlier.rowid < pending_operations.rowid
           AND earlier.status IN ('pending', 'executing')
           AND earlier.operation_type IN ${MOVES}))`,
    [id, early ? Number.MAX_SAFE_INTEGER : Math.floor(Date.now() / 1000)],
  );
  return result.rowsAffected === 1;
}

/** Longer than any sync holds on to what it fetched. */
const KEEP_DONE_MS = 60 * 60 * 1000;

/**
 * The server has carried it out. The row stays for a while, with the time in
 * milliseconds: a sync that fetched the conversation before that moment would
 * otherwise put its old state back, and a deleted mail returned to the inbox.
 */
export async function finishOperation(id: string): Promise<void> {
  const db = await getDb();
  const now = Date.now();
  await db.execute(
    "UPDATE pending_operations SET status = 'done', next_retry_at = $1, error_message = NULL WHERE id = $2",
    [now, id],
  );
  await db.execute(
    "DELETE FROM pending_operations WHERE status = 'done' AND next_retry_at < $1",
    [now - KEEP_DONE_MS],
  );
}

/**
 * Deal with operations the app was quit in the middle of. Repeating an archive
 * or a label is harmless, so those go back in line. A mail may already have
 * left, so it is marked failed for the user to decide.
 *
 * @returns how many mails were marked failed
 */
export async function recoverInterruptedOperations(): Promise<number> {
  const db = await getDb();
  const sends = await db.execute(
    `UPDATE pending_operations SET status = 'failed', error_message = $1
     WHERE status = 'executing' AND operation_type = 'sendMessage'`,
    ["sndMail closed while sending this. It may already have been sent."],
  );
  await db.execute(
    `UPDATE pending_operations SET status = 'pending' WHERE status = 'executing'`,
  );
  return sends.rowsAffected;
}

const BACKOFF_SCHEDULE = [60, 300, 900, 3600];

/**
 * Put a failed operation back in line with a longer wait. Status and wait are
 * written together, so no other run can pick it up in between.
 *
 * @returns false once the retries are used up and it is marked failed
 */
export async function incrementRetry(id: string, errorMessage?: string): Promise<boolean> {
  const db = await getDb();
  const rows = await db.select<{ retry_count: number; max_retries: number }[]>(
    `SELECT retry_count, max_retries FROM pending_operations WHERE id = $1`,
    [id],
  );
  const op = rows[0];
  if (!op) return true;

  const newCount = op.retry_count + 1;
  if (newCount >= op.max_retries) {
    await db.execute(
      `UPDATE pending_operations SET status = 'failed', retry_count = $1, error_message = $2 WHERE id = $3`,
      [newCount, errorMessage ?? null, id],
    );
    return false;
  }

  const backoffIdx = Math.min(newCount - 1, BACKOFF_SCHEDULE.length - 1);
  const delaySec = BACKOFF_SCHEDULE[backoffIdx]!;
  const nextRetryAt = Math.floor(Date.now() / 1000) + delaySec;

  await db.execute(
    `UPDATE pending_operations SET status = 'pending', retry_count = $1, next_retry_at = $2, error_message = $3 WHERE id = $4`,
    [newCount, nextRetryAt, errorMessage ?? null, id],
  );
  return true;
}

export async function getPendingOpsCount(accountId?: string): Promise<number> {
  const db = await getDb();
  if (accountId) {
    const rows = await db.select<{ count: number }[]>(
      `SELECT COUNT(*) as count FROM pending_operations WHERE account_id = $1 AND status = 'pending'`,
      [accountId],
    );
    return rows[0]?.count ?? 0;
  }
  const rows = await db.select<{ count: number }[]>(
    `SELECT COUNT(*) as count FROM pending_operations WHERE status = 'pending'`,
  );
  return rows[0]?.count ?? 0;
}

export async function getFailedOpsCount(accountId?: string): Promise<number> {
  const db = await getDb();
  if (accountId) {
    const rows = await db.select<{ count: number }[]>(
      `SELECT COUNT(*) as count FROM pending_operations WHERE account_id = $1 AND status = 'failed'`,
      [accountId],
    );
    return rows[0]?.count ?? 0;
  }
  const rows = await db.select<{ count: number }[]>(
    `SELECT COUNT(*) as count FROM pending_operations WHERE status = 'failed'`,
  );
  return rows[0]?.count ?? 0;
}

export async function getPendingOpsForResource(
  accountId: string,
  resourceId: string,
): Promise<PendingOperation[]> {
  const db = await getDb();
  return db.select<PendingOperation[]>(
    `SELECT * FROM pending_operations
     WHERE account_id = $1 AND resource_id = $2 AND status IN ('pending', 'executing')
     ORDER BY created_at ASC`,
    [accountId, resourceId],
  );
}

export async function compactQueue(accountId?: string): Promise<number> {
  const db = await getDb();

  // Get all pending ops grouped by resource
  const filter = accountId ? `AND account_id = '${accountId}'` : "";
  const ops = await db.select<PendingOperation[]>(
    `SELECT * FROM pending_operations WHERE status = 'pending' ${filter} ORDER BY created_at ASC`,
  );

  // Group by resource_id
  const byResource = new Map<string, PendingOperation[]>();
  for (const op of ops) {
    const key = `${op.account_id}:${op.resource_id}`;
    const list = byResource.get(key) ?? [];
    list.push(op);
    byResource.set(key, list);
  }

  const toDelete: string[] = [];

  for (const [, resourceOps] of byResource) {
    // Cancel out toggle pairs: star(true)+star(false), markRead(true)+markRead(false)
    for (const toggleType of ["star", "markRead"]) {
      const toggleOps = resourceOps.filter(
        (o) => o.operation_type === toggleType,
      );
      // If two ops with opposite values exist, remove both
      while (toggleOps.length >= 2) {
        const a = toggleOps.shift()!;
        const b = toggleOps.shift()!;
        const paramsA = JSON.parse(a.params);
        const paramsB = JSON.parse(b.params);
        if (
          (toggleType === "star" && paramsA.starred !== paramsB.starred) ||
          (toggleType === "markRead" && paramsA.read !== paramsB.read)
        ) {
          toDelete.push(a.id, b.id);
        }
      }
    }

    // Cancel addLabel+removeLabel for same label on same resource
    const addLabelOps = resourceOps.filter(
      (o) => o.operation_type === "addLabel",
    );
    const removeLabelOps = resourceOps.filter(
      (o) => o.operation_type === "removeLabel",
    );
    for (const addOp of addLabelOps) {
      const addParams = JSON.parse(addOp.params);
      const matchIdx = removeLabelOps.findIndex((r) => {
        const rParams = JSON.parse(r.params);
        return rParams.labelId === addParams.labelId;
      });
      if (matchIdx !== -1) {
        toDelete.push(addOp.id, removeLabelOps[matchIdx]!.id);
        removeLabelOps.splice(matchIdx, 1);
      }
    }

    // Collapse sequential moves: keep only the latest moveToFolder
    const moveOps = resourceOps.filter(
      (o) => o.operation_type === "moveToFolder",
    );
    if (moveOps.length > 1) {
      // Delete all but the last
      for (let i = 0; i < moveOps.length - 1; i++) {
        toDelete.push(moveOps[i]!.id);
      }
    }
  }

  // Delete compacted ops
  if (toDelete.length > 0) {
    const placeholders = toDelete.map((_, i) => `$${i + 1}`).join(",");
    await db.execute(
      `DELETE FROM pending_operations WHERE id IN (${placeholders})`,
      toDelete,
    );
  }

  return toDelete.length;
}

export async function clearFailedOperations(accountId?: string): Promise<void> {
  const db = await getDb();
  if (accountId) {
    await db.execute(
      `DELETE FROM pending_operations WHERE account_id = $1 AND status = 'failed'`,
      [accountId],
    );
  } else {
    await db.execute(`DELETE FROM pending_operations WHERE status = 'failed'`);
  }
}

export async function retryFailedOperations(accountId?: string): Promise<void> {
  const db = await getDb();
  if (accountId) {
    await db.execute(
      `UPDATE pending_operations SET status = 'pending', retry_count = 0, next_retry_at = NULL, error_message = NULL
       WHERE account_id = $1 AND status = 'failed'`,
      [accountId],
    );
  } else {
    await db.execute(
      `UPDATE pending_operations SET status = 'pending', retry_count = 0, next_retry_at = NULL, error_message = NULL
       WHERE status = 'failed'`,
    );
  }
}
