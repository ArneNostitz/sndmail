// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let db: DatabaseSync;
const named = (params: unknown[]) =>
  Object.fromEntries(params.map((v, i) => [`$${i + 1}`, v])) as never;
vi.mock("@/services/db/connection", async (original) => ({
  ...(await original<typeof import("./db/connection")>()),
  getDb: async () => ({
    select: async (sql: string, params: unknown[] = []) => db.prepare(sql).all(named(params)),
    execute: async (sql: string, params: unknown[] = []) => {
      const { changes } = db.prepare(sql).run(named(params));
      return { rowsAffected: Number(changes) };
    },
  }),
}));

const provider = {
  archive: vi.fn(), trash: vi.fn(), permanentDelete: vi.fn(), addLabel: vi.fn(), removeLabel: vi.fn(),
};
vi.mock("@/services/email/providerFactory", () => ({ getEmailProvider: async () => provider }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: async () => true }));

let label = "inbox";
let openId: string | null = null;
const navigateToThread = vi.fn();
vi.mock("@/router/navigate", () => ({
  getActiveLabel: () => label,
  getSelectedThreadId: () => openId,
  navigateToThread: (id: string) => navigateToThread(id),
}));

import { useToastStore } from "@/stores/toastStore";
import { useThreadStore } from "@/stores/threadStore";
import { useUndoStore } from "@/stores/undoStore";
import { ARCHIVE_NOTE, moveNote } from "@/utils/rowNote";
import { MIGRATIONS } from "./db/migrations";
import { getMessagesForThreads } from "./db/messages";
import { getPendingOperations } from "./db/pendingOperations";
import { deleteConversations, deleteOneMessage } from "./deleteMail";
import { addThreadLabel, archiveThread, removeThreadLabel, runBulkAction } from "./emailActions";
import { UNDO_MS, commitAll, undoLast, undoable } from "./undo";

vi.stubGlobal("window", Object.assign(new EventTarget(), { setTimeout, clearTimeout }));

function thread(id: string, labels: string[], messages: string[]) {
  db.prepare("INSERT INTO threads (id, account_id, subject, snippet, last_message_at, message_count, is_read) VALUES (?, 'a', ?, '', 1, ?, 1)")
    .run(id, id, messages.length);
  for (const l of labels) {
    db.prepare("INSERT INTO thread_labels (account_id, thread_id, label_id) VALUES ('a', ?, ?)").run(id, l);
  }
  messages.forEach((m, i) =>
    db.prepare("INSERT INTO messages (id, account_id, thread_id, from_address, to_addresses, snippet, date) VALUES (?, 'a', ?, 'sam@other.test', 'me@example.test', ?, ?)")
      .run(m, id, m, i + 1));
}
const labelsOf = (id: string) =>
  db.prepare("SELECT label_id FROM thread_labels WHERE thread_id = ? ORDER BY label_id").all(id).map((r) => r.label_id);
const count = (sql: string) => Number(Object.values(db.prepare(sql).get()!)[0]);
const queued = () => count("SELECT COUNT(*) FROM pending_operations WHERE status != 'done'");
const archive = (id: string, undo = undoable(ARCHIVE_NOTE)) => archiveThread("a", id, [], undo);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  db = new DatabaseSync(":memory:");
  for (const { sql } of MIGRATIONS) db.exec(sql);
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("INSERT INTO accounts (id, email) VALUES ('a', 'me@example.test')");
  for (const l of ["INBOX", "TRASH", "Label_1"]) {
    db.prepare("INSERT OR IGNORE INTO labels (id, account_id, name, type) VALUES (?, 'a', ?, 'system')").run(l, l);
  }
  thread("one", ["INBOX"], ["o1"]);
  thread("two", ["INBOX"], ["t1", "t2"]);
  thread("bin", ["TRASH"], ["b1", "b2"]);
  label = "inbox";
  openId = null;
  useToastStore.setState({ toasts: [] });
  useThreadStore.setState({ searchThreadIds: null, searchQuery: "", threads: [], visibleThreadIds: [], removingThreadIds: new Set() });
});

afterEach(async () => {
  await commitAll();
  vi.useRealTimers();
  vi.resetAllMocks();
  db.close();
});

describe("undo", () => {
  it("takes the mail out at once and tells the server when time is up", async () => {
    await archive("one");
    expect(labelsOf("one")).toEqual([]);
    expect(provider.archive).not.toHaveBeenCalled();
    expect(useUndoStore.getState().offers.map((o) => o.text)).toEqual(["Conversation archived"]);

    await vi.advanceTimersByTimeAsync(UNDO_MS);
    await commitAll();
    expect(provider.archive).toHaveBeenCalledExactlyOnceWith("one", ["o1"]);
    expect(useUndoStore.getState().offers).toEqual([]);
    expect(queued()).toBe(0);
    await undoLast();
    expect(labelsOf("one")).toEqual([]);
  });

  it("brings an archived mail back without the server ever hearing of it", async () => {
    openId = "one";
    await archive("one");
    await undoLast();
    expect(labelsOf("one")).toEqual(["INBOX"]);
    expect(navigateToThread).toHaveBeenCalledWith("one");

    await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
    expect(provider.archive).not.toHaveBeenCalled();
    expect(queued()).toBe(0);
  });

  it("takes back a whole selection with one undo", async () => {
    const undo = undoable(ARCHIVE_NOTE, 2);
    await runBulkAction(
      [{ accountId: "a", threadId: "one" }, { accountId: "a", threadId: "two" }],
      ({ threadId }) => archive(threadId, undo),
    );
    expect(useUndoStore.getState().offers.map((o) => o.text)).toEqual(["2 conversations archived"]);
    await undoLast();
    expect([labelsOf("one"), labelsOf("two")]).toEqual([["INBOX"], ["INBOX"]]);
  });

  it("goes back one action at a time", async () => {
    await archive("one");
    await archive("two");
    await undoLast();
    expect([labelsOf("one"), labelsOf("two")]).toEqual([[], ["INBOX"]]);
    await undoLast();
    expect(labelsOf("one")).toEqual(["INBOX"]);
  });

  it("puts a mail moved to a label back where it was", async () => {
    const undo = undoable(moveNote("Label_1"));
    await addThreadLabel("a", "one", "Label_1", undo);
    await removeThreadLabel("a", "one", "INBOX", undo);
    expect(labelsOf("one")).toEqual(["Label_1"]);
    await undoLast();
    expect(labelsOf("one")).toEqual(["INBOX"]);
    expect(provider.addLabel).not.toHaveBeenCalled();
  });

  it("brings one email back into its conversation, read as it was", async () => {
    await deleteOneMessage("a", "two", "t2");
    expect((await getMessagesForThreads("a", ["two"])).map((m) => m.id)).toEqual(["t1"]);
    await undoLast();
    expect((await getMessagesForThreads("a", ["two"])).map((m) => m.id)).toEqual(["t1", "t2"]);
    expect(count("SELECT message_count FROM threads WHERE id = 'two'")).toBe(2);
    expect(count("SELECT is_read FROM threads WHERE id = 'two'")).toBe(1);
  });

  it("covers a permanent delete: hidden, still there, gone when time is up", async () => {
    label = "trash";
    const inTrash = () => getMessagesForThreads("a", ["bin"], { trash: true });
    await deleteConversations([{ accountId: "a", threadId: "bin" }]);
    expect(useUndoStore.getState().hiddenThreadIds.has("bin")).toBe(true);
    expect(await inTrash()).toEqual([]);
    await undoLast();
    expect(useUndoStore.getState().hiddenThreadIds.size).toBe(0);
    expect(await inTrash()).toHaveLength(2);

    await deleteConversations([{ accountId: "a", threadId: "bin" }]);
    await commitAll();
    expect(provider.permanentDelete).toHaveBeenCalledExactlyOnceWith("bin", expect.arrayContaining(["b1", "b2"]));
    expect(count("SELECT COUNT(*) FROM threads WHERE id = 'bin'")).toBe(0);
    expect(useUndoStore.getState().hiddenMessageIds.size).toBe(0);
  });

  it("is carried out by the queue when sndMail quits before time is up", async () => {
    await archive("one");
    expect(await getPendingOperations()).toEqual([]);
    vi.setSystemTime(Date.now() + 5 * 60_000);
    expect((await getPendingOperations()).map((o) => o.operation_type)).toEqual(["archive"]);
  });

  it("lets a waiting change reach the server before a newer one", async () => {
    await archive("one");
    await addThreadLabel("a", "one", "INBOX");
    expect(provider.archive.mock.invocationCallOrder[0]).toBeLessThan(provider.addLabel.mock.invocationCallOrder[0]!);
    expect(labelsOf("one")).toEqual(["INBOX"]);
  });

  it("puts the mail back and says so when the server refuses", async () => {
    provider.archive.mockRejectedValue(new Error("403 forbidden"));
    await archive("one");
    await commitAll();
    expect(labelsOf("one")).toEqual(["INBOX"]);
    expect(useToastStore.getState().toasts.map((t) => t.title)).toEqual(["Could not archive the conversation"]);
  });
});
