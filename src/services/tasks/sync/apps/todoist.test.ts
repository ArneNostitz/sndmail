import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const settings: Record<string, string> = {};
vi.mock("@/services/db/settings", () => ({ getSecureSetting: async (key: string) => settings[key] ?? null }));

import { TaskSyncWaiting, type TaskFields } from "../types";
import { TODOIST_TOKEN_SETTING, todoistApp } from "./todoist";

const API = "https://api.todoist.com/api/v1/";
let routes: Record<string, unknown>;
let calls: { route: string; body?: unknown }[];

const remote = (id: string, extra = {}) => ({
  id, content: id, description: "", parent_id: null, priority: 1, checked: false,
  is_deleted: false, updated_at: "2026-12-28T10:00:00.000000Z", due: null, ...extra,
});
const fields = (extra: Partial<TaskFields> = {}): TaskFields => ({
  title: "T", notes: "", due: null, priority: "none", completed: false, ...extra,
});

describe("todoistApp", () => {
  beforeEach(() => {
    settings[TODOIST_TOKEN_SETTING] = "secret";
    calls = [];
    routes = {
      "GET projects?limit=200": { results: [{ id: "p1", name: "sndMail" }], next_cursor: null },
    };
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer secret");
      const route = `${init.method} ${url.replace(API, "")}`;
      calls.push({ route, ...(init.body ? { body: JSON.parse(init.body as string) } : {}) });
      const answer = routes[route];
      if (typeof answer === "number") return new Response("", { status: answer });
      if (answer === undefined) return new Response(null, { status: 204 });
      return Response.json(answer);
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("reads every page, and looks up linked tasks that left the list", async () => {
    routes["GET tasks?project_id=p1&limit=200"] = {
      results: [remote("a", { priority: 4, due: { date: "2026-12-30" } }), remote("sub", { parent_id: "a" })],
      next_cursor: "n",
    };
    routes["GET tasks?project_id=p1&limit=200&cursor=n"] = {
      results: [
        remote("b", { due: { date: "2026-12-30T15:30:00" } }),
        remote("c", { due: { date: new Date(2026, 11, 30, 9, 15).toISOString() } }),
      ],
      next_cursor: null,
    };
    routes["GET tasks/done"] = remote("done", { checked: true });
    routes["GET tasks/binned"] = remote("binned", { is_deleted: true });
    routes["GET tasks/gone"] = 404;
    const { items, fresh } = await todoistApp.open("p1", ["a", "done", "binned", "gone"], false);
    expect(fresh).toBe(false);
    expect([...items.keys()]).toEqual(["a", "b", "c", "done"]);
    expect(items.get("a")!.fields).toMatchObject({ priority: "urgent", due: { date: "2026-12-30", time: null } });
    expect(items.get("b")!.fields.due).toEqual({ date: "2026-12-30", time: "15:30" });
    expect(items.get("c")!.fields.due).toEqual({ date: "2026-12-30", time: "09:15" });
    expect(items.get("done")!.fields.completed).toBe(true);
  });

  it("does not take a failed lookup for a deleted task", async () => {
    routes["GET tasks?project_id=p1&limit=200"] = { results: [], next_cursor: null };
    routes["GET tasks/a"] = 500;
    await expect(todoistApp.open("p1", ["a"], false)).rejects.toThrow("500");
  });

  it("writes dates, clears them, and reopens before editing", async () => {
    routes["GET tasks?project_id=p1&limit=200"] = { results: [], next_cursor: null };
    routes["POST tasks"] = remote("new");
    const session = await todoistApp.open("p1", [], false);
    calls = [];
    const due = { date: "2026-12-30", time: "15:30" };
    expect(await session.create(fields({ due, priority: "high" }), "sndmail://open?account=a&thread=t")).toBe("new");
    await session.update("x", fields({ due: null }), new Set(["due", "completed"]), null);
    await session.update("x", fields({ completed: true }), new Set(["completed"]), null);
    expect(calls).toEqual([
      { route: "POST tasks", body: {
        project_id: "p1", content: "T", description: "sndmail://open?account=a&thread=t", priority: 3,
        due_datetime: new Date(2026, 11, 30, 15, 30).toISOString().replace(".000", ""),
      } },
      { route: "POST tasks/x/reopen" },
      { route: "POST tasks/x", body: { due_string: "no date" } },
      { route: "POST tasks/x/close" },
    ]);
  });

  it("says what is missing or wrong with the token", async () => {
    routes["GET projects?limit=200"] = 401;
    await expect(todoistApp.open(null, [], false)).rejects.toThrow("did not accept");
    delete settings[TODOIST_TOKEN_SETTING];
    await expect(todoistApp.open(null, [], false)).rejects.toBeInstanceOf(TaskSyncWaiting);
  });
});
