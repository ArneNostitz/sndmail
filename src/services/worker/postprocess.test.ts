import { drainWorkerPostprocessQueue } from "./postprocess";

const select = vi.fn();
const execute = vi.fn();
vi.mock("@/services/db/connection", () => ({ getDb: async () => ({ select, execute }) }));
vi.mock("@/services/filters/filterEngine", () => ({ applyFiltersToMessages: vi.fn() }));
vi.mock("@/services/smartLabels/smartLabelManager", () => ({ applySmartLabelsToMessages: vi.fn() }));
vi.mock("@/services/categorization/ruleEngine", () => ({ categorizeByRules: () => "Promotions" }));
vi.mock("@/services/db/threadCategories", () => ({
  getThreadCategoryWithManual: vi.fn().mockResolvedValue(null),
  setThreadCategory: vi.fn(),
}));
vi.mock("@/services/ai/categorizationManager", () => ({ categorizeNewThreads: vi.fn() }));
vi.mock("@/services/db/settings", () => ({ getSetting: vi.fn().mockResolvedValue("Promotions,Social") }));
vi.mock("@/services/db/bundleRules", () => ({
  getBundleRule: vi.fn().mockResolvedValue({ delivery_enabled: 1, delivery_schedule: "{}" }),
  holdThread: vi.fn(),
  getNextDeliveryTime: () => 123,
}));
vi.mock("@/services/emailActions", () => ({ archiveThread: vi.fn().mockResolvedValue({ success: true }) }));
vi.mock("@/services/gmail/sentPrune", () => ({ cachedOwnAddresses: async () => new Set(["me@x.com"]) }));
vi.mock("@/services/threading/threadLinker", () => ({
  linkSplitThreads: vi.fn().mockResolvedValue(0),
  linkThreadsBySubject: vi.fn().mockResolvedValue(0),
  linkGroupMail: vi.fn().mockResolvedValue(0),
}));
vi.mock("@/services/email/readReceipts", () => ({ backfillStoredReadReceipts: vi.fn().mockResolvedValue(0) }));
vi.mock("@/stores/toastStore", () => ({ reportError: vi.fn() }));

import { archiveThread } from "@/services/emailActions";
import { holdThread } from "@/services/db/bundleRules";
import { linkGroupMail, linkSplitThreads, linkThreadsBySubject } from "@/services/threading/threadLinker";
import { backfillStoredReadReceipts } from "@/services/email/readReceipts";
import { applyFiltersToMessages } from "@/services/filters/filterEngine";
import { applySmartLabelsToMessages } from "@/services/smartLabels/smartLabelManager";
import { reportError } from "@/stores/toastStore";

function row(overrides: Record<string, unknown> = {}) {
  return {
    account_id: "a1", provider: "gmail_api", message_id: "m1", thread_id: "t1",
    from_address: "shop@example.com", label_ids: "INBOX", attachment_count: 0,
    ...overrides,
  };
}

function queue(rows: unknown[], muted: unknown[] = [], gmail: string[] = []) {
  select.mockImplementation(async (sql: string) => {
    if (sql.includes("worker_postprocess_queue")) return rows;
    return sql.startsWith("SELECT id FROM accounts") ? gmail.map((id) => ({ id })) : muted;
  });
}

describe("drainWorkerPostprocessQueue", () => {
  beforeEach(() => vi.clearAllMocks());

  // First on purpose: the module remembers that this start has been covered
  it("joins split conversations of every Gmail account once per start, without new mail", async () => {
    vi.spyOn(console, "debug").mockImplementation(() => {});
    select.mockRejectedValue(new Error("no such table: worker_postprocess_queue"));
    await drainWorkerPostprocessQueue();
    expect(linkSplitThreads).not.toHaveBeenCalled();

    queue([], [], ["a1", "a2"]);
    vi.mocked(linkGroupMail).mockResolvedValueOnce(1);
    const refresh = vi.fn();
    window.addEventListener("sndmail-sync-done", refresh);
    await drainWorkerPostprocessQueue();
    await drainWorkerPostprocessQueue();
    window.removeEventListener("sndmail-sync-done", refresh);

    expect(vi.mocked(linkSplitThreads).mock.calls).toEqual([["a1"], ["a2"]]);
    expect(linkThreadsBySubject).toHaveBeenCalledTimes(2);
    expect(linkGroupMail).toHaveBeenCalledTimes(2);
    expect(backfillStoredReadReceipts).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("archives and holds new mail, links and checks receipts once per account, and refreshes", async () => {
    queue([row(), row({ message_id: "m2", thread_id: "t2" })]);
    const refresh = vi.fn();
    window.addEventListener("sndmail-sync-done", refresh);
    await drainWorkerPostprocessQueue();
    window.removeEventListener("sndmail-sync-done", refresh);

    expect(archiveThread).toHaveBeenCalledWith("a1", "t1", []);
    expect(archiveThread).toHaveBeenCalledWith("a1", "t2", []);
    expect(holdThread).toHaveBeenCalledWith("a1", "t1", "Promotions", 123);
    expect(linkSplitThreads).toHaveBeenCalledTimes(1);
    expect(linkThreadsBySubject).toHaveBeenCalledTimes(1);
    expect(backfillStoredReadReceipts).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the user's own mail", { from_address: "Me@x.com" }],
    ["an IMAP account", { provider: "imap" }],
    ["mail outside the inbox", { label_ids: "SENT" }],
  ])("does not archive or hold %s", async (_name, overrides) => {
    queue([row(overrides)]);
    await drainWorkerPostprocessQueue();
    expect(archiveThread).not.toHaveBeenCalled();
    expect(holdThread).not.toHaveBeenCalled();
  });

  it("does not link IMAP threads but still checks receipts", async () => {
    queue([row({ provider: "imap" })]);
    await drainWorkerPostprocessQueue();
    expect(linkSplitThreads).not.toHaveBeenCalled();
    expect(backfillStoredReadReceipts).toHaveBeenCalledWith("a1");
  });

  it("archives muted threads that returned to the inbox, with an empty queue", async () => {
    queue([], [{ account_id: "a1", id: "muted" }]);
    await drainWorkerPostprocessQueue();
    expect(archiveThread).toHaveBeenCalledWith("a1", "muted", []);
  });

  it("carries on past a failing step and drops the row after three tries", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(applyFiltersToMessages).mockRejectedValue(new Error("bad rule"));
    queue([row(), row({ message_id: "m2", thread_id: "t2" })]);
    await drainWorkerPostprocessQueue();
    expect(applySmartLabelsToMessages).toHaveBeenCalledTimes(2);
    expect(execute).not.toHaveBeenCalled();
    await drainWorkerPostprocessQueue();
    await drainWorkerPostprocessQueue();
    expect(execute).toHaveBeenCalledTimes(2);
    expect(reportError).toHaveBeenCalled();
  });
});
