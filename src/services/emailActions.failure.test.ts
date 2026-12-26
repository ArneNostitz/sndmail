/**
 * Refused actions and snoozing, against a real SQLite so "put back what this
 * action changed" is checked on actual rows.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

interface Statement {
  all(params: Record<string, unknown>): unknown[];
  run(params: Record<string, unknown>): { changes: number };
}
interface Sqlite {
  exec(sql: string): void;
  prepare(sql: string): Statement;
}
let sqlite: Sqlite;

const bind = (params: unknown[]) => Object.fromEntries(params.map((p, i) => [`$${i + 1}`, p]));
const db = {
  select: async (sql: string, params: unknown[] = []) => sqlite.prepare(sql).all(bind(params)),
  execute: async (sql: string, params: unknown[] = []) => ({
    rowsAffected: sqlite.prepare(sql).run(bind(params)).changes,
  }),
};

vi.mock("@/services/db/connection", () => ({ getDb: async () => db }));
vi.mock("@/services/email/providerFactory", () => ({ getEmailProvider: vi.fn() }));
vi.mock("@/router/navigate", () => ({
  navigateToThread: vi.fn(),
  getActiveLabel: vi.fn(() => "inbox"),
  getSelectedThreadId: vi.fn(() => null),
}));

import { getEmailProvider } from "@/services/email/providerFactory";
import { useToastStore } from "@/stores/toastStore";
import { useUIStore } from "@/stores/uiStore";
import { createMockEmailProvider } from "@/test/mocks";
import {
  archiveThread,
  trashThread,
  permanentDeleteThread,
  addThreadLabel,
  removeThreadLabel,
  executeQueuedAction,
  runBulkAction,
} from "./emailActions";
import { claimOperation, finishOperation } from "@/services/db/pendingOperations";
import { snoozeThread, startSnoozeChecker, stopSnoozeChecker } from "./snooze/snoozeManager";

let provider: ReturnType<typeof createMockEmailProvider> & { type?: string };
const reload = vi.fn();
window.addEventListener("sndmail-sync-done", reload);

const labels = () =>
  (sqlite.prepare("SELECT label_id FROM thread_labels ORDER BY label_id").all({}) as { label_id: string }[]).map(
    (r) => r.label_id,
  );
const thread = () => sqlite.prepare("SELECT * FROM threads").all({})[0] as Record<string, unknown> | undefined;
const queued = () =>
  (sqlite.prepare("SELECT operation_type FROM pending_operations WHERE status != 'done'").all({}) as { operation_type: string }[]).map(
    (r) => r.operation_type,
  );
const titles = () => useToastStore.getState().toasts.map((t) => t.title);
const refuse = () => Promise.reject(new Error("Invalid request"));
async function runChecker() {
  startSnoozeChecker();
  await new Promise((r) => setTimeout(r, 20));
  stopSnoozeChecker();
}

beforeEach(() => {
  const { DatabaseSync } = (
    process as unknown as { getBuiltinModule(id: string): { DatabaseSync: new (path: string) => Sqlite } }
  ).getBuiltinModule("node:sqlite");
  sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE threads (id TEXT, account_id TEXT, is_read INT DEFAULT 0, is_starred INT DEFAULT 0,
      is_snoozed INT DEFAULT 0, snooze_until INT, message_count INT, last_message_at INT, snippet TEXT,
      has_attachments INT);
    CREATE TABLE thread_labels (account_id TEXT, thread_id TEXT, label_id TEXT,
      UNIQUE (account_id, thread_id, label_id));
    CREATE TABLE messages (id TEXT, account_id TEXT, thread_id TEXT, date INT, snippet TEXT,
      is_read INT DEFAULT 0, is_starred INT DEFAULT 0);
    CREATE TABLE attachments (id TEXT, account_id TEXT, message_id TEXT);
    CREATE TABLE trashed_messages (account_id TEXT, message_id TEXT, UNIQUE (account_id, message_id));
    CREATE TABLE pending_operations (id TEXT, account_id TEXT, operation_type TEXT, resource_id TEXT,
      params TEXT, status TEXT DEFAULT 'pending', next_retry_at INTEGER, retry_count INTEGER DEFAULT 0,
      max_retries INTEGER DEFAULT 10, created_at INTEGER DEFAULT (unixepoch()), error_message TEXT);
    INSERT INTO threads (id, account_id) VALUES ('t1', 'a1');
    INSERT INTO thread_labels VALUES ('a1', 't1', 'INBOX'), ('a1', 't1', 'Label_1');
  `);
  provider = createMockEmailProvider();
  vi.mocked(getEmailProvider).mockResolvedValue(provider as never);
  useUIStore.setState({ isOnline: true });
  useToastStore.getState().clear();
  reload.mockClear();
});

describe("a refused action", () => {
  it("restores the labels it changed, reports it and asks the list to reload", async () => {
    provider.trash.mockImplementation(refuse);

    const result = await trashThread("a1", "t1", ["m1"]);

    expect(result.success).toBe(false);
    expect(labels()).toEqual(["INBOX", "Label_1"]);
    expect(titles()).toEqual(["Could not move the conversation to Trash"]);
    expect(reload).toHaveBeenCalled();
  });

  it("brings back one email whose delete was refused", async () => {
    sqlite.exec("INSERT INTO messages (id, account_id, thread_id, date, snippet) VALUES ('m1', 'a1', 't1', 1, 'old'), ('m2', 'a1', 't1', 2, 'new')");
    const binned = () => sqlite.prepare("SELECT message_id FROM trashed_messages").all({});
    await trashThread("a1", "t1", ["m2"]);
    expect(binned()).toHaveLength(1);
    expect(thread()).toMatchObject({ message_count: 1, snippet: "old" });

    provider.trash.mockImplementation(refuse);
    await trashThread("a1", "t1", ["m1"]);
    expect(labels()).toEqual(["INBOX", "Label_1"]);
    expect(binned()).toEqual([{ message_id: "m2" }]);
    expect(thread()).toMatchObject({ message_count: 1, snippet: "old" });

    sqlite.exec("DELETE FROM trashed_messages");
    await trashThread("a1", "t1", ["m2"]);
    expect(binned()).toEqual([]);
    expect(thread()).toMatchObject({ message_count: 2, snippet: "new" });
  });

  it("leaves alone a label the action did not change", async () => {
    provider.addLabel.mockImplementation(refuse);
    await addThreadLabel("a1", "t1", "Label_1");
    expect(labels()).toEqual(["INBOX", "Label_1"]);
  });

  it("keeps a permanently deleted thread, and deletes it once accepted", async () => {
    provider.permanentDelete.mockImplementationOnce(refuse);
    await permanentDeleteThread("a1", "t1", ["m1"]);
    expect(thread()).toBeDefined();
    expect(titles()).toEqual(["Could not delete the conversation"]);

    await permanentDeleteThread("a1", "t1", ["m1"]);
    expect(thread()).toBeUndefined();
  });

  it("is counted by a bulk action and shows one toast", async () => {
    provider.archive.mockImplementation(refuse);
    const targets = [{ accountId: "a1", threadId: "t1" }, { accountId: "a1", threadId: "t2" }];

    const { failed } = await runBulkAction(targets, (t) => archiveThread(t.accountId, t.threadId, ["m"]));

    expect(failed).toBe(2);
    expect(titles()).toEqual(["Could not archive the conversation"]);
  });

  it("is reported when it was replayed from the queue", async () => {
    provider.archive.mockImplementation(refuse);
    await expect(executeQueuedAction("a1", "archive", { threadId: "t1", messageIds: [] })).rejects.toThrow();
    expect(titles()).toEqual(["Could not archive the conversation"]);
  });
});

describe("Gmail's per-minute quota", () => {
  const busy = () => Promise.reject(new Error("Gmail API error: 403 Too many requests (rateLimitExceeded)"));
  const waiting = () => sqlite.prepare("SELECT id, status, next_retry_at FROM pending_operations ORDER BY rowid").all({}) as
    { id: string; status: string; next_retry_at: number }[];

  it("keeps a deleted conversation in Trash and tries again in a minute", async () => {
    provider.trash.mockImplementation(busy);

    const result = await trashThread("a1", "t1", ["m1"]);

    expect(result).toEqual({ success: true, queued: true });
    expect(labels()).toEqual(["Label_1", "TRASH"]);
    expect(titles()).toEqual([]);
    expect(waiting()).toMatchObject([{ status: "pending" }]);
    expect(waiting()[0]!.next_retry_at).toBeGreaterThan(Date.now() / 1000 + 50);
  });

  it("does not let a delete that waits undo a later move", async () => {
    provider.trash.mockImplementation(busy);
    await trashThread("a1", "t1", ["m1"]);
    await addThreadLabel("a1", "t1", "INBOX");
    expect(provider.addLabel).not.toHaveBeenCalled();

    const [trash, move] = waiting();
    expect(await claimOperation(move!.id, true)).toBe(false);
    expect(await claimOperation(trash!.id, true)).toBe(true);
    await finishOperation(trash!.id);
    expect(await claimOperation(move!.id, true)).toBe(true);
  });
});

it("is on record while the server is asked, and for a while after", async () => {
  const statuses = () => sqlite.prepare("SELECT status FROM pending_operations").all({}).map((r) => (r as { status: string }).status);
  let during: string[] = [];
  provider.trash.mockImplementation(async () => { during = statuses(); });
  await trashThread("a1", "t1", ["m1"]);
  expect(during).toEqual(["executing"]);
  expect(statuses()).toEqual(["done"]);

  sqlite.exec("UPDATE pending_operations SET next_retry_at = 1");
  await archiveThread("a1", "t1", ["m1"]);
  expect(statuses()).toEqual(["done"]);
});

describe("snooze", () => {
  const past = 1000;

  it("takes a Gmail thread out of the server's inbox", async () => {
    await snoozeThread("a1", "t1", past);

    expect(provider.archive).toHaveBeenCalledWith("t1", []);
    expect(labels()).toEqual(["Label_1", "SNOOZED"]);
    expect(thread()).toMatchObject({ is_snoozed: 1, snooze_until: past });
  });

  it("stays local for IMAP", async () => {
    provider.type = "imap";
    await snoozeThread("a1", "t1", past);
    await runChecker();

    expect(provider.archive).not.toHaveBeenCalled();
    expect(provider.addLabel).not.toHaveBeenCalled();
    expect(labels()).toEqual(["INBOX", "Label_1"]);
  });

  it("returns the thread and says so when the server refuses", async () => {
    provider.archive.mockImplementation(refuse);
    await snoozeThread("a1", "t1", past);

    expect(labels()).toEqual(["INBOX", "Label_1"]);
    expect(thread()).toMatchObject({ is_snoozed: 0, snooze_until: null });
    expect(titles()).toEqual(["Could not snooze the conversation"]);
  });

  it("returns to the server inbox and drops SNOOZED when the time is up", async () => {
    await snoozeThread("a1", "t1", past);
    await runChecker();

    expect(provider.addLabel).toHaveBeenCalledWith("t1", "INBOX");
    expect(labels()).toEqual(["INBOX", "Label_1"]);
    expect(thread()).toMatchObject({ is_snoozed: 0 });
  });

  it("does not replay a snooze that never reached the server once it is over", async () => {
    useUIStore.setState({ isOnline: false });
    await snoozeThread("a1", "t1", past);
    expect(queued()).toEqual(["snooze"]);

    await runChecker();

    expect(queued()).toEqual(["unsnooze"]);
  });

  it("restores the SNOOZED label after a sync rewrote the labels", async () => {
    await snoozeThread("a1", "t1", 9_999_999_999);
    sqlite.exec("DELETE FROM thread_labels WHERE label_id = 'SNOOZED'");
    await runChecker();
    expect(labels()).toContain("SNOOZED");
  });

  it("does not bring a binned thread back", async () => {
    await snoozeThread("a1", "t1", past);
    sqlite.exec("INSERT INTO thread_labels VALUES ('a1', 't1', 'TRASH')");
    await runChecker();

    expect(provider.addLabel).not.toHaveBeenCalled();
    expect(labels()).toEqual(["Label_1", "TRASH"]);
  });

  it("ends when the user moves the thread to the inbox, without a server call for SNOOZED", async () => {
    await snoozeThread("a1", "t1", 9_999_999_999);
    await addThreadLabel("a1", "t1", "INBOX");
    await removeThreadLabel("a1", "t1", "SNOOZED");

    expect(thread()).toMatchObject({ is_snoozed: 0 });
    expect(provider.removeLabel).not.toHaveBeenCalled();
  });
});
