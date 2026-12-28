import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  status: { phase: "ready" as string | null, error: null as string | null, account_id: null as string | null, updated_at: 1 },
  pendingResyncs: 0,
  pendingSyncs: 0,
  accountPhase: "syncing" as string,
  accountError: null as string | null,
  push: [] as { account_id: string; state: string; error: string | null; email: string }[],
  helperReady: true,
  permission: "authorized",
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) => {
    if (command === "worker_ensure_installed") return true;
    if (command === "worker_is_ready") return state.helperReady;
    if (command === "worker_wake") {
      state.status = { phase: "syncing", error: null, account_id: "account-1", updated_at: 2 };
    }
  }),
}));

vi.mock("@/services/db/connection", () => ({
  getDb: vi.fn(async () => ({
    select: vi.fn(async (query: string) => {
      if (query.includes("worker_push_status")) return state.push;
      if (query.includes("worker_mail_status")) return [{ ...state.status }];
      if (query.includes("worker_resync_requests")) return [{ count: state.pendingResyncs }];
      if (query.includes("worker_sync_requests")) return [{ count: state.pendingSyncs }];
      if (query.includes("worker_mail_account_status")) return [{ account_id: "account-1", phase: state.accountPhase, error: state.accountError }];
      if (query.includes("worker_notification_status")) return [{ permission: state.permission }];
      return [];
    }),
    execute: vi.fn(async (query: string) => {
      if (query.includes("INSERT OR IGNORE INTO worker_resync_requests")) state.pendingResyncs = 1;
      if (query.includes("INSERT OR IGNORE INTO worker_sync_requests")) state.pendingSyncs = 1;
    }),
  })),
}));

vi.mock("@/services/db/settings", () => ({ getSetting: vi.fn() }));
vi.mock("@/stores/toastStore", () => ({ notify: vi.fn(), reportError: vi.fn() }));
vi.mock("@/stores/uiStore", () => ({ useUIStore: { getState: vi.fn(() => ({ setSyncState: vi.fn() })) } }));
vi.mock("./postprocess", () => ({ drainWorkerPostprocessQueue: vi.fn() }));

import { attachBackgroundWorker, observeWorkerChanges, requestWorkerResync, wakeBackgroundWorkerAndWait } from "./workerClient";
import { useIdleStatusStore } from "@/stores/idleStatusStore";
import { notify, reportError } from "@/stores/toastStore";

describe("background worker sync waiting", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    state.status = { phase: "ready", error: null, account_id: null, updated_at: 1 };
    state.pendingResyncs = 0;
    state.pendingSyncs = 0;
    state.accountPhase = "syncing";
    state.accountError = null;
  });

  afterEach(() => vi.useRealTimers());

  it("waits for the helper to report the requested account as complete", async () => {
    const finished = wakeBackgroundWorkerAndWait(["account-1"]);
    await vi.advanceTimersByTimeAsync(500);
    state.status = { phase: "ready", error: null, account_id: null, updated_at: 3 };
    state.accountPhase = "ready";
    state.pendingSyncs = 0;
    await vi.advanceTimersByTimeAsync(500);
    await expect(finished).resolves.toBeUndefined();
  });

  it("keeps a full resync pending until the helper removes its durable request", async () => {
    const finished = requestWorkerResync(["account-1"]);
    await vi.advanceTimersByTimeAsync(500);
    state.status = { phase: "ready", error: null, account_id: null, updated_at: 3 };
    await vi.advanceTimersByTimeAsync(1_000);
    state.pendingResyncs = 0;
    await vi.advanceTimersByTimeAsync(500);
    await expect(finished).resolves.toBeUndefined();
  });

  it("waits on the sync request it queued, not the resync queue", async () => {
    const finished = wakeBackgroundWorkerAndWait(["account-1"]);
    let settled = false;
    void finished.then(() => { settled = true; }, () => { settled = true; });
    await vi.advanceTimersByTimeAsync(500);
    // The helper reports itself idle between accounts while the queued row is
    // still there. Polling the wrong table used to resolve right here.
    state.status = { phase: "ready", error: null, account_id: null, updated_at: 3 };
    state.accountPhase = "ready";
    await vi.advanceTimersByTimeAsync(1_000);
    expect(settled).toBe(false);

    state.pendingSyncs = 0;
    await vi.advanceTimersByTimeAsync(500);
    await expect(finished).resolves.toBeUndefined();
  });

  it("surfaces a helper-reported failure", async () => {
    const finished = wakeBackgroundWorkerAndWait(["account-1"]);
    const rejection = expect(finished).rejects.toThrow("mailbox unavailable");
    await vi.advanceTimersByTimeAsync(500);
    state.status = { phase: "error", error: "mailbox unavailable", account_id: null, updated_at: 3 };
    state.accountPhase = "error";
    state.accountError = "mailbox unavailable";
    state.pendingSyncs = 0;
    await vi.advanceTimersByTimeAsync(500);
    await rejection;
  });
});

describe("the helper's push connections", () => {
  it("reach the app, and a failure is announced once", async () => {
    vi.useFakeTimers();
    state.push = [{ account_id: "account-1", state: "connected", error: null, email: "me@example.com" }];
    const stop = observeWorkerChanges();
    await vi.advanceTimersByTimeAsync(0);
    expect(useIdleStatusStore.getState().statuses["account-1"]).toBe("connected");
    expect(reportError).not.toHaveBeenCalled();

    state.push = [{ ...state.push[0]!, state: "failed", error: "provider authentication failed" }];
    await vi.advanceTimersByTimeAsync(5_000);
    expect(useIdleStatusStore.getState().statuses["account-1"]).toBe("failed");
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(
      "me@example.com is not receiving new mail",
      expect.stringContaining("re-authorized"),
      expect.anything(),
    );
    stop();
    vi.useRealTimers();
  });
});

describe("starting the background helper", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(notify).mockClear();
    state.helperReady = true;
    state.permission = "authorized";
  });

  afterEach(() => vi.useRealTimers());

  it("does not hold up the app or warn while a helper needs a few seconds", async () => {
    state.helperReady = false;
    await expect(attachBackgroundWorker()).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(12_000);
    state.helperReady = true;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(notify).not.toHaveBeenCalled();
  });

  it("warns once about a helper that never starts", async () => {
    state.helperReady = false;
    await attachBackgroundWorker();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(vi.mocked(notify).mock.calls[0]?.[1]).toBe("Background mail did not start");
  });

  it("says when macOS blocks the helper's notifications", async () => {
    state.permission = "denied";
    await attachBackgroundWorker();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(vi.mocked(notify).mock.calls[0]?.[4]?.[0]?.label).toBe("Open System Settings");
  });

  it("stays quiet when the refusal on record is out of date", async () => {
    state.permission = "denied";
    await attachBackgroundWorker();
    await vi.advanceTimersByTimeAsync(3_000);
    state.permission = "authorized";
    await vi.advanceTimersByTimeAsync(10_000);
    expect(notify).not.toHaveBeenCalled();
  });
});
