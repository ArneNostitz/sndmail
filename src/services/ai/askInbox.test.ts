import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchResult } from "@/services/db/search";

vi.mock("@/services/db/search", () => ({ searchMessages: vi.fn(), filterMessagesForSearch: vi.fn() }));
vi.mock("@/services/db/messages", () => ({ getMessageBodies: vi.fn() }));
vi.mock("@/services/search/semanticSearchRuntime", () => ({
  isSemanticSearchReady: vi.fn(() => false),
  semanticSearch: vi.fn(),
}));
vi.mock("./aiService", () => ({ askInbox: vi.fn(async () => "On Friday [1]") }));

import { filterMessagesForSearch, searchMessages } from "@/services/db/search";
import { getMessageBodies } from "@/services/db/messages";
import { isSemanticSearchReady, semanticSearch } from "@/services/search/semanticSearchRuntime";
import { askInbox } from "./aiService";
import { askMyInbox, extractSearchTerms } from "./askInbox";

const row = (id: string, date = 1): SearchResult => ({
  message_id: id, account_id: "a1", thread_id: `t-${id}`, subject: id, from_name: null,
  from_address: "ada@example.com", snippet: "snippet", match_excerpt: null, date,
  thread_date: date, rank: 0,
});

describe("extractSearchTerms", () => {
  it("keeps the words that carry the question", () => {
    expect(extractSearchTerms("When is Ada's plumber coming, and is Ada home?")).toEqual([
      "Ada", "plumber", "coming", "home",
    ]);
  });
});

describe("askMyInbox", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isSemanticSearchReady).mockReturnValue(false);
    vi.mocked(getMessageBodies).mockResolvedValue([]);
  });

  it("finds a mail that has only some of the words, rare ones first", async () => {
    const noise = Array.from({ length: 12 }, (_, i) => row(`noise${i}`, 100 + i));
    vi.mocked(searchMessages).mockImplementation(async (term) =>
      term === "plumber" ? [row("visit")] : term === "coming" ? noise : [],
    );
    const { sourceMessages } = await askMyInbox("Is the plumber coming tomorrow?", ["a1", "a2"]);
    expect(sourceMessages[0]?.message_id).toBe("visit");
    expect(searchMessages).toHaveBeenCalledWith(
      "plumber", undefined, expect.any(Number),
      expect.objectContaining({ accountIds: ["a1", "a2"], excludeSpamTrash: true }),
    );
  });

  it("gives the model the part of the body that matched, not the preview", async () => {
    vi.mocked(searchMessages).mockResolvedValue([row("visit")]);
    vi.mocked(getMessageBodies).mockResolvedValue([
      { account_id: "a1", id: "visit", body_html: null, snippet: "snippet",
        body_text: `${"intro ".repeat(600)}the plumber comes Friday` },
    ]);
    await askMyInbox("plumber?", ["a1"]);
    const context = vi.mocked(askInbox).mock.calls[0]![1];
    expect(context).toContain("[1]");
    expect(context).toContain("the plumber comes Friday");
    expect(context.length).toBeLessThan(1500);
  });

  it("adds what the semantic index finds in the same mailboxes", async () => {
    vi.mocked(searchMessages).mockResolvedValue([]);
    vi.mocked(isSemanticSearchReady).mockReturnValue(true);
    vi.mocked(semanticSearch).mockResolvedValue({
      hits: [{ id: "x", title: "", metadata: { messageId: "pipes" } }],
    });
    vi.mocked(filterMessagesForSearch).mockResolvedValue([row("pipes")]);
    const { sourceMessages } = await askMyInbox("plumber?", ["a1"]);
    expect(sourceMessages.map((m) => m.message_id)).toEqual(["pipes"]);
  });
});
