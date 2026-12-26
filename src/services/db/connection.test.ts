import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock Database before importing module under test
const mockExecute = vi.fn();
const mockSelect = vi.fn();
const mockDb = { execute: mockExecute, select: mockSelect };

vi.mock("@tauri-apps/plugin-sql", () => ({
  default: {
    load: vi.fn(() => Promise.resolve(mockDb)),
  },
}));

// Use dynamic import so mocks are in place
const { withWriteLock, getDb } = await import("./connection");

describe("withWriteLock", () => {
  beforeEach(() => vi.clearAllMocks());

  it("issues no BEGIN or COMMIT: the pool would split them across connections", async () => {
    await withWriteLock(async (db) => {
      await db.execute("UPDATE threads SET is_read = 1");
    });

    expect(mockExecute.mock.calls.map((c) => c[0])).toEqual(["UPDATE threads SET is_read = 1"]);
  });

  it("runs one holder at a time", async () => {
    const log: string[] = [];
    await Promise.all([
      withWriteLock(async () => {
        log.push("a-start");
        await new Promise((r) => setTimeout(r, 10));
        log.push("a-end");
      }),
      withWriteLock(async () => {
        log.push("b");
      }),
    ]);

    expect(log).toEqual(["a-start", "a-end", "b"]);
  });

  it("passes the error on and lets the next one run", async () => {
    const failed = withWriteLock(async () => {
      throw new Error("first failed");
    });
    let ran = false;
    const next = withWriteLock(async () => {
      ran = true;
    });

    await expect(failed).rejects.toThrow("first failed");
    await next;
    expect(ran).toBe(true);
  });
});

describe("getDb", () => {
  it("returns the same instance on repeated calls", async () => {
    const db1 = await getDb();
    const db2 = await getDb();
    expect(db1).toBe(db2);
  });
});
