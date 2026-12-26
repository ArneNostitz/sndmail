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
import { linkGroupMail, linkSplitThreads } from "./threadLinker";

const DAY = 86_400_000;
const GROUP = ["me", "ann", "ben", "cleo", "dan", "eve", "finn"].map((name) => `"${name}, A" <${name}@x.at>`).join(", ");

beforeEach(() => {
  db.exec(`
    DROP TABLE IF EXISTS threads; DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS thread_labels;
    CREATE TABLE threads (account_id TEXT, id TEXT, subject TEXT, last_message_at INTEGER, merged_into TEXT,
      merged_by TEXT, PRIMARY KEY (account_id, id));
    CREATE TABLE messages (account_id TEXT, id TEXT, thread_id TEXT, from_address TEXT, to_addresses TEXT,
      cc_addresses TEXT, message_id_header TEXT, in_reply_to_header TEXT, is_read_receipt INTEGER DEFAULT 0);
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

describe("linkGroupMail", () => {
  function round(id: string, at: number, { to = GROUP, answer = "ben@x.at", subject = "Termin Wasserleitung" } = {}) {
    thread(id, at, { subject });
    message(id, `${id}-1`, null, "office@manager.at", to);
    if (answer) message(id, `${id}-2`, null, answer, to);
  }

  it("joins a mail sent twice to the same group, each with its own answers", async () => {
    round("first", DAY);
    round("second", 2 * DAY, { answer: "cleo@x.at", subject: "Re: Termin Wasserleitung" });
    expect(await linkGroupMail("a")).toBe(1);
    expect(roots()).toEqual({ first: "first", second: "first" });
  });

  it.each([
    ["nobody answered", { answer: "" }],
    ["it went to other people", { to: "a1@y.at, a2@y.at, a3@y.at, a4@y.at, a5@y.at, a6@y.at" }],
    ["it went to one person", { to: "me@x.at" }],
    ["the subject differs", { subject: "Termin Gasleitung" }],
  ])("keeps two apart when %s", async (_why, second) => {
    round("first", DAY);
    round("second", 2 * DAY, second);
    expect(await linkGroupMail("a")).toBe(0);
  });

  it("keeps two apart that are more than a month from each other", async () => {
    round("first", DAY);
    round("second", 40 * DAY);
    expect(await linkGroupMail("a")).toBe(0);
  });
});
