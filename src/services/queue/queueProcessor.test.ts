import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/stores/uiStore", () => ({
  useUIStore: {
    getState: vi.fn(() => ({ isOnline: true, setPendingOpsCount: vi.fn() })),
  },
}));

vi.mock("../db/pendingOperations", () => ({
  getPendingOperations: vi.fn(() => Promise.resolve([])),
  updateOperationStatus: vi.fn(() => Promise.resolve()),
  finishOperation: vi.fn(() => Promise.resolve()),
  incrementRetry: vi.fn(() => Promise.resolve(true)),
  claimOperation: vi.fn(() => Promise.resolve(true)),
  recoverInterruptedOperations: vi.fn(() => Promise.resolve(0)),
  getPendingOpsCount: vi.fn(() => Promise.resolve(0)),
  compactQueue: vi.fn(() => Promise.resolve(0)),
}));

vi.mock("@/services/worker/workerClient", () => ({ wakeBackgroundWorker: vi.fn(async () => {}) }));

vi.mock("../emailActions", () => ({
  executeQueuedAction: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/utils/networkErrors", () => ({
  classifyError: vi.fn(() => ({
    type: "permanent",
    isRetryable: false,
    message: "error",
  })),
}));

vi.mock("../backgroundCheckers", () => ({
  createBackgroundChecker: vi.fn((_name: string, fn: () => Promise<void>) => ({
    start: () => fn(),
    stop: vi.fn(),
  })),
}));

import { useUIStore } from "@/stores/uiStore";
import {
  getPendingOperations,
  updateOperationStatus,
  finishOperation,
  incrementRetry,
  compactQueue,
  claimOperation,
  recoverInterruptedOperations,
} from "../db/pendingOperations";
import { executeQueuedAction } from "../emailActions";
import { classifyError } from "@/utils/networkErrors";
import { startQueueProcessor, stopQueueProcessor, triggerQueueFlush } from "./queueProcessor";
import { useToastStore } from "@/stores/toastStore";
import { createMockUIStoreState } from "@/test/mocks";

const mockSetPendingOpsCount = vi.fn();

describe("queueProcessor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useUIStore.getState).mockReturnValue(createMockUIStoreState({
      setPendingOpsCount: mockSetPendingOpsCount,
    }) as never);
    vi.mocked(getPendingOperations).mockResolvedValue([]);
  });

  it("skips processing when offline", async () => {
    vi.mocked(useUIStore.getState).mockReturnValue(createMockUIStoreState({
      isOnline: false,
      setPendingOpsCount: mockSetPendingOpsCount,
    }) as never);
    await triggerQueueFlush();
    expect(getPendingOperations).not.toHaveBeenCalled();
  });

  it("compacts queue before processing", async () => {
    await triggerQueueFlush();
    expect(compactQueue).toHaveBeenCalled();
  });

  it("processes pending operations successfully", async () => {
    vi.mocked(getPendingOperations).mockResolvedValueOnce([
      {
        id: "op-1",
        account_id: "acct-1",
        operation_type: "archive",
        resource_id: "t1",
        params: '{"threadId":"t1","messageIds":[]}',
        status: "pending",
        retry_count: 0,
        max_retries: 10,
        next_retry_at: null,
        created_at: 1000,
        error_message: null,
      },
    ]);

    await triggerQueueFlush();

    expect(claimOperation).toHaveBeenCalledWith("op-1");
    expect(executeQueuedAction).toHaveBeenCalledWith("acct-1", "archive", {
      threadId: "t1",
      messageIds: [],
    });
    expect(finishOperation).toHaveBeenCalledWith("op-1");
  });

  it("retries on retryable errors", async () => {
    vi.mocked(getPendingOperations).mockResolvedValueOnce([
      {
        id: "op-1",
        account_id: "acct-1",
        operation_type: "star",
        resource_id: "t1",
        params: '{"threadId":"t1","messageIds":[],"starred":true}',
        status: "pending",
        retry_count: 0,
        max_retries: 10,
        next_retry_at: null,
        created_at: 1000,
        error_message: null,
      },
    ]);
    vi.mocked(executeQueuedAction).mockRejectedValueOnce(new Error("Failed to fetch"));
    vi.mocked(classifyError).mockReturnValueOnce({
      type: "network",
      isRetryable: true,
      message: "Failed to fetch",
    });

    await triggerQueueFlush();

    expect(incrementRetry).toHaveBeenCalledWith("op-1", "Failed to fetch");
    expect(finishOperation).not.toHaveBeenCalled();
  });

  it("marks as failed on permanent errors", async () => {
    vi.mocked(getPendingOperations).mockResolvedValueOnce([
      {
        id: "op-1",
        account_id: "acct-1",
        operation_type: "archive",
        resource_id: "t1",
        params: '{"threadId":"t1","messageIds":[]}',
        status: "pending",
        retry_count: 0,
        max_retries: 10,
        next_retry_at: null,
        created_at: 1000,
        error_message: null,
      },
    ]);
    vi.mocked(executeQueuedAction).mockRejectedValueOnce(new Error("Bad request"));
    vi.mocked(classifyError).mockReturnValueOnce({
      type: "permanent",
      isRetryable: false,
      message: "Bad request",
    });

    await triggerQueueFlush();

    expect(updateOperationStatus).toHaveBeenCalledWith("op-1", "failed", "Bad request");
  });

  const queuedSend = {
    id: "send-1",
    account_id: "acct-1",
    operation_type: "sendMessage",
    resource_id: "r1",
    params: '{"rawBase64Url":"abc"}',
    status: "pending",
    retry_count: 0,
    max_retries: 10,
    next_retry_at: null,
    created_at: 1000,
    error_message: null,
  };

  it("sends a queued mail once when two runs overlap", async () => {
    vi.mocked(getPendingOperations).mockResolvedValueOnce([queuedSend]).mockResolvedValueOnce([queuedSend]);
    const taken = new Set<string>();
    vi.mocked(claimOperation).mockImplementation(async (id) => !taken.has(id) && !!taken.add(id));

    await Promise.all([triggerQueueFlush(), triggerQueueFlush()]);

    expect(executeQueuedAction).toHaveBeenCalledTimes(1);
    vi.mocked(claimOperation).mockResolvedValue(true);
  });

  it("does not retry a mail that went out but could not be taken off the queue", async () => {
    vi.mocked(getPendingOperations).mockResolvedValueOnce([queuedSend]);
    vi.mocked(finishOperation).mockRejectedValueOnce(new Error("database is locked"));

    await triggerQueueFlush();

    expect(incrementRetry).not.toHaveBeenCalled();
    expect(updateOperationStatus).not.toHaveBeenCalled();
  });

  it.each([
    ["is refused", false],
    ["runs out of retries", true],
  ])("tells the user when a queued mail %s", async (_case, isRetryable) => {
    useToastStore.getState().clear();
    vi.mocked(getPendingOperations).mockResolvedValueOnce([queuedSend]);
    vi.mocked(executeQueuedAction).mockRejectedValueOnce(new Error("no"));
    vi.mocked(classifyError).mockReturnValueOnce({ type: "network", isRetryable, message: "no" });
    vi.mocked(incrementRetry).mockResolvedValueOnce(false);

    await triggerQueueFlush();

    expect(useToastStore.getState().toasts[0]?.title).toBe("Email not sent");
  });

  it("recovers interrupted work before the first run only", async () => {
    useToastStore.getState().clear();
    vi.mocked(recoverInterruptedOperations).mockResolvedValueOnce(1);

    startQueueProcessor();
    await vi.waitFor(() => expect(getPendingOperations).toHaveBeenCalledTimes(1));
    stopQueueProcessor();
    startQueueProcessor();
    await vi.waitFor(() => expect(getPendingOperations).toHaveBeenCalledTimes(2));
    stopQueueProcessor();

    expect(recoverInterruptedOperations).toHaveBeenCalledTimes(1);
    expect(useToastStore.getState().toasts[0]?.title).toBe("An email may not have been sent");
  });

  it("updates pending count after processing", async () => {
    await triggerQueueFlush();
    expect(mockSetPendingOpsCount).toHaveBeenCalledWith(0);
  });

  it("start and stop work without errors", () => {
    startQueueProcessor();
    stopQueueProcessor();
  });
});
