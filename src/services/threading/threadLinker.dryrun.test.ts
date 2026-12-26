// @vitest-environment node
/**
 * What the linker would do to a real mailbox. Skipped unless pointed at a
 * *copy* of sndmail.db, which it changes:
 *
 *   SNDMAIL_DB_COPY=/path/copy.db npx vitest run src/services/threading/threadLinker.dryrun.test.ts
 */
import { DatabaseSync } from "node:sqlite";
import { it, vi } from "vitest";

const path = process.env.SNDMAIL_DB_COPY;
const db = path ? new DatabaseSync(path) : null;
const bind = (params: unknown[]) =>
  Object.fromEntries(params.map((value, i) => [`$${i + 1}`, value])) as never;

vi.mock("@/services/db/connection", () => ({
  getDb: async () => ({
    select: async (sql: string, params: unknown[] = []) => db!.prepare(sql).all(bind(params)),
    execute: async (sql: string, params: unknown[] = []) => db!.prepare(sql).run(bind(params)),
  }),
}));

import { collectOwnAddresses } from "@/services/accounts/ownAddresses";
import { getThreadsForAccounts, NO_LIMIT } from "@/services/db/threads";
import { linkGroupMail, linkSplitThreads, linkThreadsBySubject } from "./threadLinker";

const rules = { linkSplitThreads, linkThreadsBySubject, linkGroupMail };
const all = <T>(sql: string, ...params: string[]) => db!.prepare(sql).all(...params) as T[];
const log = (line: string) => process.stdout.write(`${line}\n`);

interface Part {
  id: string;
  root: string;
  subject: string | null;
  merged_by: string | null;
  emails: number;
  labels: string | null;
}

it.skipIf(!db)("reports every join and every row it takes out of a list", async () => {
  const accounts = all<{ id: string; provider: string }>("SELECT * FROM accounts");
  const chains = all(
    `SELECT 1 FROM threads t JOIN threads r ON r.account_id = t.account_id AND r.id = t.merged_into
     WHERE r.merged_into IS NOT NULL`);
  log(`Merged into a thread that is itself merged away: ${chains.length}`);

  for (const { id } of accounts.filter((a) => a.provider === "gmail_api")) {
    log(`\nAccount ${id}`);
    const own = await collectOwnAddresses(accounts as never, [id]);
    const labels = all<{ label_id: string }>(
      "SELECT DISTINCT label_id FROM thread_labels WHERE account_id = ?", id);
    const readLists = async () => {
      const lists = new Map<string, string[]>();
      const started = performance.now();
      for (const { label_id } of labels) {
        const rows = await getThreadsForAccounts([id], label_id, NO_LIMIT, 0, own);
        lists.set(label_id, rows.map((row) => row.id));
      }
      log(`  ${labels.length} lists read in ${Math.round(performance.now() - started)} ms`);
      return lists;
    };
    const roots = () => new Map(all<{ id: string; root: string }>(
      "SELECT id, COALESCE(merged_into, id) AS root FROM threads WHERE account_id = ?", id)
      .map((row) => [row.id, row.root]));

    const rootBefore = roots();
    const before = await readLists();
    for (const [name, rule] of Object.entries(rules)) {
      const started = performance.now();
      const joined = await rule(id);
      log(`  ${name}: ${joined} joined in ${Math.round(performance.now() - started)} ms`);
    }
    for (const [name, rule] of Object.entries(rules)) {
      const joined = await rule(id);
      if (joined > 0) log(`  NOT STABLE: a second ${name} joined ${joined} more`);
    }

    const conversations = new Map<string, Part[]>();
    for (const part of all<Part>(
      `SELECT t.id, COALESCE(t.merged_into, t.id) AS root, t.subject, t.merged_by,
              (SELECT COUNT(*) FROM messages m WHERE m.account_id = t.account_id AND m.thread_id = t.id) AS emails,
              (SELECT GROUP_CONCAT(l.label_id) FROM thread_labels l
               WHERE l.account_id = t.account_id AND l.thread_id = t.id) AS labels
       FROM threads t WHERE t.account_id = ?`, id)) {
      conversations.set(part.root, [...(conversations.get(part.root) ?? []), part]);
    }
    for (const parts of conversations.values()) {
      const old = new Set(parts.map((part) => rootBefore.get(part.id)));
      if (old.size < 2) continue;
      log(`  JOINED ${old.size} conversations:`);
      for (const part of parts) {
        log(`    ${part.id} [${part.merged_by ?? "root"}] ${part.emails} emails, "${part.subject}" (${part.labels})`);
      }
    }

    // Whatever a list showed before has to be in it still, and only once
    const rootAfter = roots();
    const after = await readLists();
    for (const [label, rows] of before) {
      const now = after.get(label) ?? [];
      const shown = new Set(now.map((row) => rootAfter.get(row)));
      const lost = rows.filter((row) => !shown.has(rootAfter.get(row)));
      if (lost.length > 0) log(`  PROBLEM in ${label}: lost ${lost.join(", ")}`);
      if (shown.size < now.length) log(`  PROBLEM in ${label}: ${now.length - shown.size} shown twice`);
      if (rows.length !== now.length) log(`  ${label}: ${rows.length} rows before, ${now.length} after`);
    }
  }
}, 600_000);
