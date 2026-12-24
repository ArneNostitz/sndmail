// @vitest-environment jsdom
import { getDb } from "@/services/db/connection";
import { backfillHtmlBodyText } from "./bodyTextBackfill";

vi.mock("@/services/db/connection", () => ({ getDb: vi.fn() }));

describe("backfillHtmlBodyText", () => {
  const rows = new Map<string, { html: string | null; text: string | null }>();
  const db = {
    select: vi.fn(async (_sql: string, [limit]: [number]) =>
      [...rows]
        .filter(([, row]) => row.text === null && row.html !== null)
        .slice(0, limit)
        .map(([id, row]) => ({ account_id: "a", id, body_html: row.html })),
    ),
    execute: vi.fn(async (_sql: string, [text, , id]: [string, string, string]) => {
      rows.get(id)!.text = text;
    }),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    rows.clear();
    vi.mocked(getDb).mockResolvedValue(db as never);
  });

  it("works through every HTML-only message and leaves the others alone", async () => {
    for (let i = 0; i < 120; i++) rows.set(`m${i}`, { html: `<p>Order ${i}</p>`, text: null });
    rows.set("plain", { html: "<p>rich</p>", text: "plain" });
    expect(await backfillHtmlBodyText()).toBe(120);
    expect(rows.get("m119")!.text).toBe("Order 119");
    expect(rows.get("plain")!.text).toBe("plain");
  });

  it("marks a mail with nothing readable so it is not read again", async () => {
    rows.set("m", { html: "<img src='x.png'>", text: null });
    await backfillHtmlBodyText();
    expect(rows.get("m")!.text).toBe("");
    expect(await backfillHtmlBodyText()).toBe(0);
  });

  it("picks up mail that arrived while it was running, without a second run", async () => {
    rows.set("m1", { html: "<p>one</p>", text: null });
    const first = backfillHtmlBodyText();
    rows.set("m2", { html: "<p>two</p>", text: null });
    expect(await backfillHtmlBodyText()).toBe(0);
    await first;
    expect(rows.get("m2")!.text).toBe("two");
  });
});
