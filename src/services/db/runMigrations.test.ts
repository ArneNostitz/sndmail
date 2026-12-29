// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";

let db: DatabaseSync;
const executed: string[] = [];
vi.mock("./connection", () => ({
  getDb: async () => ({
    select: async (sql: string) => db.prepare(sql).all(),
    execute: async (sql: string) => {
      executed.push(sql.trim());
      db.exec(sql);
    },
  }),
}));

interface Migration { version: number; description: string; statements: string[] }
const invoke = vi.fn(async (_command: string, { version, description, statements }: Migration) => {
  for (const statement of statements) db.exec(statement);
  db.prepare("INSERT INTO _migrations (version, description) VALUES (?, ?)").run(version, description);
});
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args: Migration) => invoke(command, args),
}));

import { MIGRATIONS, runMigrations } from "./migrations";

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  executed.length = 0;
  invoke.mockClear();
});

describe("runMigrations", () => {
  it("builds the whole schema on an empty database, and does nothing the second time", async () => {
    await runMigrations();
    expect(invoke.mock.calls.map(([, m]) => m.version)).toEqual(MIGRATIONS.map((m) => m.version));
    invoke.mockClear();
    await runMigrations();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("never opens a transaction through the pooled SQL plugin", async () => {
    await runMigrations();
    expect(executed.filter((sql) => /^(BEGIN|COMMIT|ROLLBACK)/i.test(sql))).toEqual([]);
  });

  it("stops at a migration that fails", async () => {
    invoke.mockRejectedValueOnce("migration 1: database is locked");
    await expect(runMigrations()).rejects.toBe("migration 1: database is locked");
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
