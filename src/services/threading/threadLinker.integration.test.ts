// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const db = new DatabaseSync(":memory:");
const bind = (params: unknown[]) =>
  Object.fromEntries(params.map((value, i) => [`$${i + 1}`, value])) as never;

vi.mock("@/services/db/connection", () => ({
  getDb: async () => ({
    select: async (sql: string, params: unknown[] = []) => db.prepare(sql).all(bind(params)),
    execute: async (sql: string, params: unknown[] = []) => db.prepare(sql).run(bind(params)),
  }),
}));
vi.mock("@/services/db/accounts", () => ({ getAllAccounts: async () => [{ id: "a", email: "me@x.at" }] }));
vi.mock("@/services/accounts/ownAddresses", () => ({ collectOwnAddresses: async () => ["me@x.at"] }));

import { separateConversation } from "@/services/db/threads";
import { linkSplitThreads, linkThreadsByPeople } from "./threadLinker";

const DAY = 86_400_000;
const GROUP = ["me", "ann", "ben", "cleo", "dan", "eve", "finn"].map((name) => `"${name}, A" <${name}@x.at>`).join(", ");

beforeEach(() => {
  db.exec(`
    DROP TABLE IF EXISTS threads; DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS thread_labels;
    CREATE TABLE threads (account_id TEXT, id TEXT, subject TEXT, last_message_at INTEGER, merged_into TEXT,
      merged_by TEXT, PRIMARY KEY (account_id, id));
    CREATE TABLE messages (account_id TEXT, id TEXT, thread_id TEXT, from_address TEXT, to_addresses TEXT,
      cc_addresses TEXT, message_id_header TEXT, in_reply_to_header TEXT, is_read_receipt INTEGER DEFAULT 0,
      date INTEGER DEFAULT 0, sent_by_me INTEGER);
    CREATE TABLE thread_labels (account_id TEXT, thread_id TEXT, label_id TEXT);
  `);
});
afterAll(() => db.close());

function thread(id: string, at: number, { subject = id, label = "INBOX", into = null as string | null } = {}) {
  db.prepare("INSERT INTO threads VALUES ('a', ?, ?, ?, ?, ?)").run(id, subject, at, into, into && "header");
  db.prepare("INSERT INTO thread_labels VALUES ('a', ?, ?)").run(id, label);
}

/** Message ids double as Message-ID headers. */
function message(threadId: string, id: string, replyTo: string | null = null, from = "ann@x.at", to = GROUP) {
  db.prepare(`INSERT INTO messages (account_id, id, thread_id, from_address, to_addresses, cc_addresses, message_id_header, in_reply_to_header)
    VALUES ('a', ?, ?, ?, ?, '', ?, ?)`).run(id, threadId, from, to, `<${id}>`, replyTo && `<${replyTo}>`);
}

const roots = () => Object.fromEntries(
  (db.prepare("SELECT id, COALESCE(merged_into, id) AS root FROM threads ORDER BY id").all() as { id: string; root: string }[])
    .map((row) => [row.id, row.root]));

describe("linkSplitThreads", () => {
  it("ties pieces together through threads that were merged before", async () => {
    // The replies that join the pieces sit in parts folded away earlier
    thread("offers", 1);
    thread("works", 2, { into: "offers" });
    thread("auto-1", 3, { label: "TRASH" });
    thread("asbestos", 6, { into: "auto-1" });
    thread("auto-2", 4, { label: "TRASH" });
    thread("private", 5, { label: "Label_1" });
    message("offers", "o1");
    message("works", "w1", "o1");
    message("asbestos", "s1", "w1");
    message("auto-1", "x1", "s1");
    message("auto-2", "x2", "s1");
    message("private", "p1", "s1");

    expect(await linkSplitThreads("a")).toBe(3);
    expect(new Set(Object.values(roots()))).toEqual(new Set(["offers"]));
    expect(await linkSplitThreads("a")).toBe(0);
  });

  it("never files a conversation in use under one lying in Trash", async () => {
    thread("auto", 1, { label: "TRASH" });
    thread("live", 2);
    message("live", "l1");
    message("auto", "x1", "l1");
    await linkSplitThreads("a");
    expect(roots()).toEqual({ auto: "live", live: "live" });
  });

  it("leaves conversations without a link alone", async () => {
    thread("one", 1, { subject: "Same" });
    thread("two", 2, { subject: "Same" });
    message("one", "m1");
    message("two", "m2", "not-here");
    expect(await linkSplitThreads("a")).toBe(0);
  });

  it("does not undo a separation by the user", async () => {
    thread("one", 1);
    thread("two", 2);
    message("one", "m1");
    message("two", "m2", "m1");
    expect(await linkSplitThreads("a")).toBe(1);
    await separateConversation("a", "one");
    expect(await linkSplitThreads("a")).toBe(0);
    expect(roots()).toEqual({ one: "one", two: "two" });
  });
});

describe("linkThreadsByPeople", () => {
  const subject = "Termin Wasserleitung";
  const at = (id: string, day: number) => db.prepare("UPDATE messages SET date = ? WHERE thread_id = ?").run(day * DAY, id);

  it("joins a mail sent twice to a group, and the answers that came apart from it", async () => {
    thread("first", 1, { subject });
    message("first", "f1", null, "office@manager.at");
    thread("second", 2, { subject });
    message("second", "s1", null, "office@manager.at");
    thread("answer", 3, { subject: "AW: : Termin Wasserleitung", label: "Label_1" });
    message("answer", "a1", null, "ben@x.at", "office@manager.at");
    expect(await linkThreadsByPeople("a")).toBe(2);
    expect(roots()).toEqual({ first: "first", second: "first", answer: "first" });
    expect(await linkThreadsByPeople("a")).toBe(0);
  });

  it("finds the subject in a part of a conversation that was joined before", async () => {
    thread("root", 1, { subject: "Angebote Bleileitungen" });
    message("root", "r1");
    thread("part", 2, { subject, into: "root" });
    message("part", "p1");
    thread("late", 3, { subject });
    message("late", "l1", null, "ben@x.at");
    expect(await linkThreadsByPeople("a")).toBe(1);
    expect(roots()).toEqual({ root: "root", part: "root", late: "root" });
  });

  it.each([
    ["another subject", () => thread("two", 2, { subject: "Termin Gasleitung" })],
    ["a trashed one", () => thread("two", 2, { subject, label: "TRASH" })],
    ["spam", () => thread("two", 2, { subject, label: "SPAM" })],
    ["more than a month between them", () => { thread("two", 2, { subject }); at("one", 40); }],
  ])("keeps apart: %s", async (_name, second) => {
    thread("one", 1, { subject });
    message("one", "m1");
    second();
    message("two", "m2");
    expect(await linkThreadsByPeople("a")).toBe(0);
  });

  it("does not undo a separation by the user", async () => {
    thread("one", 1, { subject });
    message("one", "m1");
    thread("two", 2, { subject });
    message("two", "m2");
    expect(await linkThreadsByPeople("a")).toBe(1);
    await separateConversation("a", "two");
    expect(await linkThreadsByPeople("a")).toBe(0);
  });
});
