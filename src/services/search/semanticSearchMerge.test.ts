import type { SearchResult } from "@/services/db/search";
import type { SemanticHit } from "./semanticSearchRuntime";
import { combineSearchMatches, semanticHitMessageId } from "./semanticSearchMerge";

function hit(messageId: string, overrides: Partial<SemanticHit> = {}): SemanticHit {
  return {
    id: `doc-${messageId}`,
    title: "A subject",
    snippet: `snippet of ${messageId}`,
    metadata: { account: "a", threadId: "stale", messageId },
    ...overrides,
  };
}

function row(messageId: string, threadId: string, threadDate: number, excerpt: string | null = null): SearchResult {
  return {
    message_id: messageId,
    account_id: "a",
    thread_id: threadId,
    subject: null,
    from_name: null,
    from_address: null,
    snippet: null,
    match_excerpt: excerpt,
    date: threadDate,
    thread_date: threadDate,
    rank: 0,
  };
}

const keys = (matches: Map<string, unknown>) => [...matches.keys()];

describe("combineSearchMatches", () => {
  it("interleaves semantic and keyword threads by date", () => {
    const keyword = [row("k-new", "t-new", 30), row("k-old", "t-old", 10)];
    const semantic = [row("s-mid", "t-mid", 20), row("s-top", "t-top", 40)];
    const hits = [hit("s-mid"), hit("s-top")];
    expect(keys(combineSearchMatches(keyword, hits, semantic, "newest"))).toEqual([
      "t-top", "t-new", "t-mid", "t-old",
    ]);
    expect(keys(combineSearchMatches([...keyword].reverse(), hits, semantic, "oldest"))).toEqual([
      "t-old", "t-mid", "t-new", "t-top",
    ]);
  });

  it("puts semantic threads after keyword ones by relevance, best first", () => {
    const matches = combineSearchMatches(
      [row("k", "t-k", 1)],
      [hit("s-best"), hit("s-next")],
      [row("s-next", "t-next", 99), row("s-best", "t-best", 5)],
      "relevance",
    );
    expect(keys(matches)).toEqual(["t-k", "t-best", "t-next"]);
  });

  it("drops hits the mail database did not confirm", () => {
    const matches = combineSearchMatches([], [hit("gone"), hit("kept")], [row("kept", "t1", 1)], "newest");
    expect(keys(matches)).toEqual(["t1"]);
  });

  it("keeps the keyword excerpt of a thread found both ways, and both messages", () => {
    const matches = combineSearchMatches(
      [row("k", "t1", 1, "keyword  excerpt")],
      [hit("s")],
      [row("s", "t1", 1)],
      "newest",
    );
    expect(matches.get("t1")).toMatchObject({ messageIds: new Set(["k", "s"]), excerpt: "keyword excerpt" });
  });

  it("prefers the matching passage over the message snippet", () => {
    const evidence = { passage: " the  passage ", titleContext: null, distance: 0.2 };
    const matches = combineSearchMatches([], [hit("s", { semanticEvidence: evidence })], [row("s", "t1", 1)], "newest");
    expect(matches.get("t1")?.excerpt).toBe("the passage");
  });
});

describe("semanticHitMessageId", () => {
  it("ignores hits without a usable message id", () => {
    expect(semanticHitMessageId(hit("m1"))).toBe("m1");
    expect(semanticHitMessageId(hit("m1", { metadata: {} }))).toBeNull();
  });
});
