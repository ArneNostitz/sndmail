// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { beforeEach, afterAll, vi } from "vitest";

const db = new DatabaseSync(":memory:");

vi.mock("@/services/db/connection", () => ({
  getDb: async () => ({
    select: async <T>(sql: string, params: unknown[] = []) =>
      db.prepare(sql).all(
        Object.fromEntries(params.map((value, i) => [`$${i + 1}`, value])) as never,
      ) as T,
  }),
}));

import { getMessagesWithPeople } from "./messages";

beforeEach(() => {
  db.exec(`
    DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS thread_labels; DROP TABLE IF EXISTS trashed_messages;
    CREATE TABLE messages (
      id TEXT, account_id TEXT, thread_id TEXT, from_address TEXT, to_addresses TEXT,
      cc_addresses TEXT, date INTEGER, is_read_receipt INTEGER DEFAULT 0,
      sent_by_me INTEGER,
      PRIMARY KEY (account_id, id)
    );
    CREATE TABLE trashed_messages (account_id TEXT, message_id TEXT);
    CREATE TABLE thread_labels (account_id TEXT, thread_id TEXT, label_id TEXT);
  `);
});
afterAll(() => db.close());

function add(id: string, from: string, date: number, extra: { to?: string; account?: string; labels?: string[]; receipt?: number; sentByMe?: number } = {}) {
  const account = extra.account ?? "a";
  db.prepare("INSERT INTO messages VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)")
    .run(id, account, `t-${id}`, from, extra.to ?? "me@home.org", date, extra.receipt ?? 0, extra.sentByMe ?? null);
  for (const label of extra.labels ?? ["INBOX"]) {
    db.prepare("INSERT INTO thread_labels VALUES (?, ?, ?)").run(account, `t-${id}`, label);
  }
}

const ids = async (...args: Parameters<typeof getMessagesWithPeople>) =>
  (await getMessagesWithPeople(...args)).map((m) => m.id);

const own = ["me@home.org"];

it("collects a sender across mailboxes with the user's replies, newest first", async () => {
  add("1", "Sam@Acme.com", 1);
  add("2", "me@home.org", 2, { to: "Sam <sam@acme.com>", labels: ["SENT"] });
  add("3", "sam@acme.com", 3, { account: "b" });
  add("4", "bob@acme.com", 4);
  add("5", "me@home.org", 5, { to: "bob@acme.com", labels: ["SENT"] });
  expect(await ids(["a", "b"], ["sam@acme.com"], own, 10)).toEqual(["3", "2", "1"]);
  expect(await ids(["a"], ["sam@acme.com"], own, 10)).toEqual(["2", "1"]);
});

it("collects a host with its subdomains, and mixes it with a sender elsewhere", async () => {
  add("1", "bob@acme.com", 1);
  add("2", "noreply@mail.acme.com", 2);
  add("3", "x@notacme.com", 3);
  add("4", "kim@beta.io", 4);
  expect(await ids(["a"], ["acme.com"], own, 10)).toEqual(["2", "1"]);
  expect(await ids(["a"], ["acme.com", "kim@beta.io"], own, 10)).toEqual(["4", "2", "1"]);
});

it("leaves out mail a server sent in the user's name", async () => {
  add("1", "me@home.org", 1, { to: "sam@acme.com", sentByMe: 0 });
  add("2", "me@home.org", 2, { to: "sam@acme.com", sentByMe: 1 });
  expect(await ids(["a"], ["sam@acme.com"], own, 10)).toEqual(["2"]);
});

it("treats an underscore as itself", async () => {
  add("1", "me@home.org", 1, { to: "a_b@x.com", labels: ["SENT"] });
  add("2", "me@home.org", 2, { to: "acb@x.com", labels: ["SENT"] });
  expect(await ids(["a"], ["a_b@x.com"], own, 10)).toEqual(["1"]);
});

it("leaves out trash, spam, receipts and drafts never sent", async () => {
  add("1", "sam@acme.com", 1, { labels: ["TRASH"] });
  add("2", "sam@acme.com", 2, { labels: ["SPAM"] });
  add("3", "sam@acme.com", 3, { receipt: 1 });
  add("4", "me@home.org", 4, { to: "sam@acme.com", labels: ["DRAFT"] });
  add("5", "me@home.org", 5, { to: "sam@acme.com", labels: ["DRAFT", "SENT"] });
  add("6", "sam@acme.com", 6, { labels: ["INBOX", "DRAFT"] });
  expect(await ids(["a"], ["sam@acme.com"], own, 10)).toEqual(["6", "5"]);
});

it("pages without skipping or repeating mail that shares a timestamp", async () => {
  for (const id of ["1", "2", "3", "4", "5"]) add(id, "sam@acme.com", 7);
  const first = await getMessagesWithPeople(["a"], ["sam@acme.com"], own, 2);
  const last = first[first.length - 1]!;
  expect(first.map((m) => m.id)).toEqual(["5", "4"]);
  expect(await ids(["a"], ["sam@acme.com"], own, 10, last)).toEqual(["3", "2", "1"]);
});

it("asks nothing for an empty scope", async () => {
  add("1", "sam@acme.com", 1);
  expect(await ids(["a"], [], own, 10)).toEqual([]);
});
