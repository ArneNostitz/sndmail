// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const db = new DatabaseSync(":memory:");
const named = (params: unknown[]) => Object.fromEntries(params.map((value, i) => [`$${i + 1}`, value])) as never;

vi.mock("@/services/db/connection", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/db/connection")>()),
  getDb: async () => ({
    select: async (sql: string, params: unknown[] = []) => db.prepare(sql).all(named(params)),
    execute: async (sql: string, params: unknown[] = []) => db.prepare(sql).run(named(params)),
  }),
}));

const { addThreadLabel } = vi.hoisted(() => ({ addThreadLabel: vi.fn() }));
vi.mock("@/services/emailActions", () => ({
  addThreadLabel,
  runBulkAction: async (targets: unknown[], run: (t: unknown) => Promise<unknown>) => {
    let failed = 0;
    for (const target of targets) await run(target).catch(() => { failed++; });
    return { failed };
  },
}));

import { getFiltersForAccount, insertFilter, updateFilter } from "@/services/db/filters";
import { getSenderLabelIds, labelSender, stopLabelingSender } from "./labelSender";

const WORK = { id: "Label_1", name: "Work" };

beforeEach(() => {
  addThreadLabel.mockReset().mockResolvedValue({ success: true });
  db.exec(`
    DROP TABLE IF EXISTS filter_rules; DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS thread_labels;
    CREATE TABLE filter_rules (
      id TEXT PRIMARY KEY, account_id TEXT, name TEXT, is_enabled INTEGER DEFAULT 1, criteria_json TEXT,
      actions_json TEXT, sort_order INTEGER DEFAULT 0, created_at INTEGER DEFAULT 0
    );
    CREATE TABLE messages (id TEXT, account_id TEXT, thread_id TEXT, from_address TEXT);
    CREATE TABLE thread_labels (account_id TEXT, thread_id TEXT, label_id TEXT);
    INSERT INTO messages VALUES
      ('1', 'a', 'plain', 'Bob@x.com'), ('2', 'a', 'plain', 'bob@x.com'),
      ('3', 'a', 'has-it', 'bob@x.com'), ('4', 'a', 'trashed', 'bob@x.com'),
      ('5', 'a', 'lookalike', 'notbob@x.com'), ('6', 'b', 'other-mailbox', 'bob@x.com');
    INSERT INTO thread_labels VALUES ('a', 'plain', 'INBOX'), ('a', 'has-it', 'Label_1'), ('a', 'trashed', 'TRASH');
  `);
});

afterAll(() => db.close());

describe("labelSender", () => {
  it("labels exactly that sender's conversations and adds a rule for new mail", async () => {
    expect(await labelSender("a", "bob@x.com", WORK)).toEqual({ labeled: 1, failed: 0 });
    expect(addThreadLabel.mock.calls).toEqual([["a", "plain", "Label_1"]]);
    const [rule] = await getFiltersForAccount("a");
    expect(JSON.parse(rule!.criteria_json)).toEqual({ from: "bob@x.com" });
    expect(JSON.parse(rule!.actions_json)).toEqual({ applyLabel: "Label_1" });
    expect(await getSenderLabelIds("a", "BOB@x.com")).toEqual(["Label_1"]);
  });

  it("reuses the rule it made, also one that was switched off", async () => {
    await labelSender("a", "bob@x.com", WORK);
    const [rule] = await getFiltersForAccount("a");
    await updateFilter(rule!.id, { isEnabled: false });
    expect(await getSenderLabelIds("a", "bob@x.com")).toEqual([]);
    await labelSender("a", "bob@x.com", WORK);
    expect(await getFiltersForAccount("a")).toHaveLength(1);
    expect(await getSenderLabelIds("a", "bob@x.com")).toEqual(["Label_1"]);
  });

  it("stops with only its own rule, not one that does more", async () => {
    await insertFilter({ accountId: "a", name: "mine", criteria: { from: "bob@x.com" }, actions: { applyLabel: "Label_1", archive: true } });
    await labelSender("a", "bob@x.com", WORK);
    await stopLabelingSender("a", "bob@x.com", "Label_1");
    expect((await getFiltersForAccount("a")).map((r) => r.name)).toEqual(["mine"]);
  });

  it("counts conversations the server refused", async () => {
    addThreadLabel.mockResolvedValue({ success: false, error: "no" });
    expect(await labelSender("a", "bob@x.com", WORK)).toEqual({ labeled: 0, failed: 1 });
  });
});
