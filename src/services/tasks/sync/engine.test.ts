import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The merge is only as good as the SQL under it, so this runs on a real
// database with the real migrations. Only the todo app is made up.
const { db } = vi.hoisted(() => ({ db: { current: null as unknown as DatabaseSync } }));
vi.mock("@/services/db/connection", () => ({
  getDb: async () => ({
    select: async (sql: string, params: unknown[] = []) => db.current.prepare(sql).all(...bind(sql, params)),
    execute: async (sql: string, params: unknown[] = []) => db.current.prepare(sql).run(...bind(sql, params)),
  }),
}));
type Bound = Parameters<ReturnType<DatabaseSync["prepare"]>["run"]>;
function bind(sql: string, params: unknown[]): Bound {
  return (sql.includes("$1")
    ? [Object.fromEntries(params.map((value, i) => [`$${i + 1}`, value]))]
    : params) as Bound;
}

// Stands in for the Rust command that applies one migration.
type Migration = { version: number; description: string; statements: string[] };
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (_command: string, { version, description, statements }: Migration) => {
    for (const statement of statements) db.current.exec(statement);
    db.current.prepare("INSERT INTO _migrations (version, description) VALUES (?, ?)").run(version, description);
  },
}));

import { runMigrations } from "@/services/db/migrations";
import {
  completeTask, deleteTask, getTaskById, insertTask, updateTask, uncompleteTask, type DbTask,
} from "@/services/db/tasks";
import { hasUnsyncedTasks } from "@/services/db/taskSync";
import { makeDue } from "../taskDue";
import { syncTaskApp } from "./engine";
import { cleanFields } from "./fields";
import type { RemoteItem, TaskApp, TaskFields } from "./types";

class FakeApp implements TaskApp {
  id = "reminders" as const;
  keepsTime = true;
  container: string | null = null;
  items = new Map<string, RemoteItem>();
  writes: string[] = [];
  private next = 1;
  project = (fields: TaskFields) => {
    const clean = cleanFields(fields);
    return this.keepsTime ? clean : { ...clean, due: clean.due && { ...clean.due, time: null } };
  };
  async open() {
    const fresh = this.container === null;
    this.container ??= `list-${this.next++}`;
    return {
      container: this.container,
      fresh,
      items: new Map(this.items),
      create: async (fields: TaskFields) => {
        const id = `r${this.next++}`;
        this.items.set(id, { fields: structuredClone(fields), modifiedAt: 0 });
        this.writes.push(`create ${fields.title}`);
        return id;
      },
      update: async (id: string, fields: TaskFields, changed: ReadonlySet<string>) => {
        this.items.set(id, { fields: structuredClone(fields), modifiedAt: 0 });
        this.writes.push(`update ${[...changed].join()}`);
      },
      remove: async (id: string) => {
        this.items.delete(id);
        this.writes.push("remove");
      },
    };
  }
  /** Someone edits the item over there. */
  edit(title: string, change: Partial<TaskFields>, modifiedAt = 0) {
    const [id, item] = [...this.items].find(([, i]) => i.fields.title === title)!;
    this.items.set(id, { fields: { ...item.fields, ...change }, modifiedAt });
  }
  add(id: string, fields: Partial<TaskFields>) {
    this.items.set(id, {
      fields: { title: id, notes: "", due: null, priority: "none", completed: false, ...fields },
      modifiedAt: 0,
    });
  }
  delete(title: string) {
    for (const [id, item] of this.items) if (item.fields.title === title) this.items.delete(id);
  }
  titles = () => [...this.items.values()].map((i) => i.fields.title);
}

let app: FakeApp;
let known: string | null;
const sync = async () => {
  app.writes = [];
  known = (await syncTaskApp(app, known, false)).container;
};
const tasks = () => db.current.prepare("SELECT * FROM tasks ORDER BY rowid").all() as unknown as DbTask[];

describe("syncTaskApp", () => {
  beforeEach(async () => {
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    db.current = new DatabaseSync(":memory:");
    vi.spyOn(console, "log").mockImplementation(() => {});
    await runMigrations();
    app = new FakeApp();
    known = null;
  });

  it("copies open tasks once, leaves finished ones out, and then rests", async () => {
    const done = await insertTask({ accountId: null, title: "Done" });
    await completeTask(done);
    await insertTask({
      accountId: null, title: "Call", description: "ask about it", priority: "high", ...makeDue("2026-12-30", "15:30"),
    });
    await sync();
    expect([...app.items.values()].map((i) => i.fields)).toEqual([{
      title: "Call", notes: "ask about it", priority: "high", completed: false,
      due: { date: "2026-12-30", time: "15:30" },
    }]);
    await sync();
    expect(app.writes).toEqual([]);
    expect(tasks()).toHaveLength(2);
    expect(await hasUnsyncedTasks("reminders")).toBe(false);
  });

  it("carries changes both ways, field by field", async () => {
    const id = await insertTask({ accountId: null, title: "Call", description: "a" });
    await sync();
    await updateTask(id, { description: "b" });
    app.edit("Call", { title: "Call Anna", due: { date: "2026-12-31", time: null } });
    await sync();
    expect(app.writes).toEqual(["update notes"]);
    expect(await getTaskById(id)).toMatchObject({
      title: "Call Anna", description: "b", due_date: makeDue("2026-12-31").dueDate, due_has_time: 0,
    });
    await updateTask(id, { ...makeDue("2027-01-02", "09:00") });
    await sync();
    expect(app.writes).toEqual(["update due"]);
    expect([...app.items.values()][0]!.fields.due).toEqual({ date: "2027-01-02", time: "09:00" });
    await updateTask(id, { dueDate: null });
    await sync();
    expect([...app.items.values()][0]!.fields.due).toBeNull();
  });

  it("lets the newer side win when both changed the same field", async () => {
    const id = await insertTask({ accountId: null, title: "Call" });
    await sync();
    await updateTask(id, { title: "Here" });
    app.edit("Call", { title: "There" }, 1);
    await sync();
    expect(app.titles()).toEqual(["Here"]);
    await updateTask(id, { title: "Here again" });
    app.edit("Here", { title: "There, later" }, Date.now() / 1000 + 60);
    await sync();
    expect((await getTaskById(id))?.title).toBe("There, later");
  });

  it("finishes and reopens on either side", async () => {
    const id = await insertTask({ accountId: null, title: "Call" });
    await sync();
    app.edit("Call", { completed: true });
    await sync();
    expect((await getTaskById(id))?.is_completed).toBe(1);
    await uncompleteTask(id);
    await sync();
    expect([...app.items.values()][0]!.fields.completed).toBe(false);
  });

  it("makes the next one when a repeating task is finished over there", async () => {
    await insertTask({
      accountId: null, title: "Water", recurrenceRule: '{"type":"daily","interval":1}', ...makeDue("2026-12-30"),
    });
    await sync();
    app.edit("Water", { completed: true });
    await sync();
    expect(tasks().map((t) => [t.is_completed, t.due_date])).toEqual([
      [1, makeDue("2026-12-30").dueDate], [0, makeDue("2026-12-31").dueDate],
    ]);
    expect(app.items.size).toBe(2);
    await sync();
    expect(tasks()).toHaveLength(2);
  });

  it("removes the copy of a task deleted here", async () => {
    const id = await insertTask({ accountId: null, title: "Call" });
    await sync();
    await deleteTask(id);
    expect(await hasUnsyncedTasks("reminders")).toBe(true);
    await sync();
    expect(app.items.size).toBe(0);
    await sync();
    expect(tasks()).toHaveLength(0);
  });

  it("marks a task done, not deleted, when its copy is deleted", async () => {
    const id = await insertTask({ accountId: null, title: "Call" });
    await sync();
    app.delete("Call");
    await sync();
    expect((await getTaskById(id))?.is_completed).toBe(1);
    await sync();
    expect(app.items.size).toBe(0);
    await uncompleteTask(id);
    await sync();
    expect(app.titles()).toEqual(["Call"]);
  });

  it("fills a new list again when the whole list was deleted", async () => {
    const id = await insertTask({ accountId: null, title: "Call" });
    await sync();
    app.container = null;
    app.items.clear();
    await sync();
    expect(app.titles()).toEqual(["Call"]);
    expect((await getTaskById(id))?.is_completed).toBe(0);
  });

  it("brings in what was added over there", async () => {
    await insertTask({ accountId: null, title: "Mine" });
    await sync();
    app.add("x1", { title: "Theirs", notes: "n", due: { date: "2026-12-30", time: "08:00" } });
    app.add("x2", { title: "Long done", completed: true });
    await sync();
    expect(tasks().map((t) => t.title)).toEqual(["Mine", "Theirs"]);
    expect(tasks()[1]).toMatchObject({ account_id: null, description: "n", ...{ due_has_time: 1 } });
    await sync();
    expect(app.writes).toEqual([]);
  });

  it("recognises its copies after the app gave them new ids", async () => {
    await insertTask({ accountId: null, title: "Call" });
    await sync();
    app.items = new Map([...app.items.values()].map((item) => ["new", item]));
    await sync();
    expect(tasks()).toMatchObject([{ title: "Call", is_completed: 0 }]);
    expect(app.items.size).toBe(1);
  });

  it("keeps the time set here when an app without times moves the day", async () => {
    app.keepsTime = false;
    const id = await insertTask({ accountId: null, title: "Call", ...makeDue("2026-12-30", "15:30") });
    await sync();
    await sync();
    expect((await getTaskById(id))?.due_date).toBe(makeDue("2026-12-30", "15:30").dueDate);
    app.edit("Call", { due: { date: "2027-01-05", time: null } });
    await sync();
    expect(await getTaskById(id)).toMatchObject({ due_date: makeDue("2027-01-05", "15:30").dueDate, due_has_time: 1 });
  });

  it("leaves subtasks and the tasks of removed accounts out", async () => {
    const parent = await insertTask({ accountId: null, title: "Parent" });
    await insertTask({ accountId: null, title: "Child", parentId: parent });
    await insertTask({ accountId: "gone", title: "Orphan" });
    await sync();
    expect(app.titles()).toEqual(["Parent"]);
  });
});
