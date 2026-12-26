import { beforeEach, describe, expect, it, vi } from "vitest";

const select = vi.fn();
const execute = vi.fn();
vi.mock("./connection", () => ({ getDb: vi.fn(async () => ({ select, execute })) }));

import { getAiCache, setAiCache } from "./aiCache";

describe("aiCache", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns an answer only for the conversation it was given about", async () => {
    await setAiCache("a", "t", "summary", "2:m2", "All agreed");
    const stored = execute.mock.calls[0]![1][4];
    select.mockResolvedValue([{ content: stored }]);
    expect(await getAiCache("a", "t", "summary", "2:m2")).toBe("All agreed");
    expect(await getAiCache("a", "t", "summary", "3:m3")).toBeNull();
  });

  it("ignores answers stored before the basis was recorded", async () => {
    for (const content of ["A plain summary", '["one","two"]', "null"]) {
      select.mockResolvedValue([{ content }]);
      expect(await getAiCache("a", "t", "summary", "1:m1")).toBeNull();
    }
  });
});
