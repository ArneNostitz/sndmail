import { createBackgroundChecker, type BackgroundChecker } from "../backgroundCheckers";
import { useUIStore } from "@/stores/uiStore";
import {
  getPendingOperations,
  updateOperationStatus,
  finishOperation,
  incrementRetry,
  getPendingOpsCount,
  claimOperation,
  recoverInterruptedOperations,
  compactQueue,
} from "../db/pendingOperations";
import { wakeBackgroundWorker } from "@/services/worker/workerClient";
import { executeQueuedAction } from "../emailActions";
import { classifyError } from "@/utils/networkErrors";
import { reportError } from "@/stores/toastStore";

const BATCH_SIZE = 50;

let checker: BackgroundChecker | null = null;
let recovered = false;

/** Failed operations, with Retry and Clear, are listed under Accounts. */
const openFailedOperations = { label: "View", run: () => useUIStore.getState().openSettings("accounts") };

async function processQueue(): Promise<void> {
  // Skip if offline
  if (!useUIStore.getState().isOnline) return;

  // Compact first to eliminate redundant ops
  await compactQueue();

  // Get pending operations
  const ops = await getPendingOperations(undefined, BATCH_SIZE);
  if (ops.length === 0) {
    await updatePendingCount();
    return;
  }

  let carriedOut = false;
  for (const op of ops) {
    // Runs overlap: the timer, coming back online, and a slow upload that is
    // still going. Without the claim each of them sent the same mail again.
    if (!(await claimOperation(op.id))) continue;

    try {
      const params = JSON.parse(op.params) as Record<string, unknown>;
      await executeQueuedAction(op.account_id, op.operation_type, params);
    } catch (err) {
      const classified = classifyError(err);
      let willRetry = false;
      if (classified.isRetryable) {
        willRetry = await incrementRetry(op.id, classified.message);
      } else {
        await updateOperationStatus(op.id, "failed", classified.message);
      }
      if (!willRetry && op.operation_type === "sendMessage") {
        reportError("Email not sent", err, openFailedOperations);
      }
      continue;
    }

    // Outside the try: it was carried out, so a failure here must not retry it
    await finishOperation(op.id);
    carriedOut = true;
  }
  // Sync left these conversations alone in the meantime
  if (carriedOut) void wakeBackgroundWorker().catch(() => {});

  await updatePendingCount();
}

async function updatePendingCount(): Promise<void> {
  const count = await getPendingOpsCount();
  useUIStore.getState().setPendingOpsCount(count);
}

/**
 * Only before this session's first run: after that an operation marked as
 * executing really is.
 */
async function recoverThenProcess(): Promise<void> {
  if (!recovered) {
    const interruptedSends = await recoverInterruptedOperations();
    recovered = true;
    if (interruptedSends > 0) {
      reportError(
        "An email may not have been sent",
        "sndMail closed while sending it. Check your Sent folder before you retry it.",
        openFailedOperations,
      );
    }
  }
  await processQueue();
}

export function startQueueProcessor(): void {
  if (checker) return;
  checker = createBackgroundChecker("QueueProcessor", recoverThenProcess, 30_000);
  checker.start();
}

export function stopQueueProcessor(): void {
  checker?.stop();
  checker = null;
}

/**
 * Trigger an immediate queue flush (e.g., when coming back online).
 * Returns a promise that resolves when processing completes.
 */
export async function triggerQueueFlush(): Promise<void> {
  try {
    await processQueue();
  } catch (err) {
    console.error("[QueueProcessor] flush failed:", err);
  }
}
