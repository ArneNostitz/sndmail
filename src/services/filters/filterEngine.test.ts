import { describe, it, expect, vi, beforeEach } from "vitest";
import { messageMatchesFilter, computeFilterActions, applyFiltersToMessages } from "./filterEngine";
import type { FilterCriteria, FilterActions } from "../db/filters";
import { createMockParsedMessage } from "@/test/mocks";
import { getEnabledFiltersForAccount } from "../db/filters";
import { getAccount } from "../db/accounts";
import * as actions from "../emailActions";
import { pinThread } from "../db/threads";
import { setThreadCategory } from "../db/threadCategories";
import { getTasksForThread, insertTask } from "../db/tasks";
import { snoozeThread } from "../snooze/snoozeManager";
import { TASKS_CHANGED_EVENT } from "../tasks/taskSource";

vi.mock("../db/filters", () => ({ getEnabledFiltersForAccount: vi.fn() }));
vi.mock("../db/accounts", () => ({ getAccount: vi.fn() }));
vi.mock("../db/threads", () => ({ pinThread: vi.fn(async () => {}) }));
vi.mock("../db/threadCategories", () => ({ setThreadCategory: vi.fn(async () => {}) }));
vi.mock("../db/tasks", () => ({ getTasksForThread: vi.fn(async () => []), insertTask: vi.fn(async () => "id") }));
vi.mock("../snooze/snoozeManager", () => ({ snoozeThread: vi.fn(async () => ({ success: true })) }));
vi.mock("../emailActions", () => {
  const ok = () => vi.fn(() => Promise.resolve({ success: true }));
  return {
    addThreadLabel: ok(),
    removeThreadLabel: ok(),
    markThreadRead: ok(),
    starThread: ok(),
    moveImapThread: ok(),
    archiveThread: ok(),
    trashThread: ok(),
  };
});

describe("applyFiltersToMessages", () => {
  const run = async (provider: string, filter: FilterActions) => {
    vi.mocked(getAccount).mockResolvedValue({ provider } as never);
    vi.mocked(getEnabledFiltersForAccount).mockResolvedValue([
      { criteria_json: "{}", actions_json: JSON.stringify(filter) },
    ] as never);
    await applyFiltersToMessages("acc-1", [createMockParsedMessage()]);
  };

  beforeEach(() => vi.clearAllMocks());

  it("archives on IMAP by moving the new messages", async () => {
    await run("imap", { archive: true });

    expect(actions.archiveThread).toHaveBeenCalledWith("acc-1", "thread-1", ["msg-1"]);
  });

  it("moves once to the label's folder when a rule labels and archives", async () => {
    await run("imap", { applyLabel: "folder-Projects", archive: true, markRead: true });

    expect(actions.moveImapThread).toHaveBeenCalledWith("acc-1", "thread-1", ["msg-1"], "folder-Projects");
    expect(actions.archiveThread).not.toHaveBeenCalled();
    expect(vi.mocked(actions.markThreadRead).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(actions.moveImapThread).mock.invocationCallOrder[0]!,
    );
  });

  it("lets trash win on IMAP", async () => {
    await run("imap", { applyLabel: "folder-Projects", archive: true, trash: true });

    expect(actions.trashThread).toHaveBeenCalledWith("acc-1", "thread-1", ["msg-1"]);
    expect(actions.moveImapThread).not.toHaveBeenCalled();
    expect(actions.archiveThread).not.toHaveBeenCalled();
  });

  it("trashes only the matched mail on Gmail", async () => {
    await run("gmail_api", { trash: true });

    expect(actions.trashThread).toHaveBeenCalledWith("acc-1", "thread-1", ["msg-1"]);
    expect(actions.addThreadLabel).not.toHaveBeenCalled();
  });

  it("makes one linked task for a conversation", async () => {
    const changed = vi.fn();
    window.addEventListener(TASKS_CHANGED_EVENT, changed);
    vi.mocked(getEnabledFiltersForAccount).mockResolvedValue([
      { criteria_json: "{}", actions_json: '{"addTask":true}' },
      { criteria_json: "{}", actions_json: '{"addTask":true}' },
    ] as never);
    await applyFiltersToMessages("acc-1", [
      createMockParsedMessage({ subject: "Sign the lease" }),
      createMockParsedMessage({ id: "msg-2", subject: "Re: Sign the lease" }),
    ]);
    window.removeEventListener(TASKS_CHANGED_EVENT, changed);

    expect(insertTask).toHaveBeenCalledTimes(1);
    expect(insertTask).toHaveBeenCalledWith({
      id: "rule:acc-1:msg-1", accountId: "acc-1", title: "Sign the lease", threadId: "thread-1", threadAccountId: "acc-1",
    });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an open task", { id: "x", is_completed: 0, kind: "task" }, 0],
    ["this email's task, already done", { id: "rule:acc-1:msg-1", is_completed: 1, kind: "task" }, 0],
    ["an older task, already done", { id: "x", is_completed: 1, kind: "task" }, 1],
    ["only a reminder", { id: "x", is_completed: 0, kind: "reminder" }, 1],
  ])("with %s on the conversation", async (_name, task, added) => {
    vi.mocked(getTasksForThread).mockResolvedValueOnce([task] as never);
    await run("gmail_api", { addTask: true });
    expect(insertTask).toHaveBeenCalledTimes(added);
  });

  it("stars important mail, and tells Gmail it is important", async () => {
    await run("gmail_api", { important: true });
    expect(actions.starThread).toHaveBeenCalledWith("acc-1", "thread-1", [], true);
    expect(actions.addThreadLabel).toHaveBeenCalledWith("acc-1", "thread-1", "IMPORTANT");

    vi.clearAllMocks();
    await run("imap", { important: true });
    expect(actions.starThread).toHaveBeenCalledWith("acc-1", "thread-1", ["msg-1"], true);
    expect(actions.moveImapThread).not.toHaveBeenCalled();
  });

  it("pins and sets the category", async () => {
    await run("imap", { pin: true, category: "Updates" });
    expect(pinThread).toHaveBeenCalledWith("acc-1", "thread-1");
    expect(setThreadCategory).toHaveBeenCalledWith("acc-1", "thread-1", "Updates", true);
  });

  it.each(["gmail_api", "imap"])("snoozes instead of archiving on %s", async (provider) => {
    await run(provider, { snooze: "tomorrow", archive: true });
    expect(snoozeThread).toHaveBeenCalledWith("acc-1", "thread-1", expect.any(Number));
    expect(vi.mocked(snoozeThread).mock.calls[0]![2]).toBeGreaterThan(Date.now() / 1000);
    expect(actions.removeThreadLabel).not.toHaveBeenCalled();
    expect(actions.archiveThread).not.toHaveBeenCalled();
  });

  it.each(["gmail_api", "imap"])("does not snooze binned mail on %s", async (provider) => {
    await run(provider, { snooze: "tomorrow", trash: true });
    expect(actions.trashThread).toHaveBeenCalled();
    expect(snoozeThread).not.toHaveBeenCalled();
  });
});

describe("messageMatchesFilter", () => {
  it("matches from criteria (case-insensitive)", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { from: "alice" };
    expect(messageMatchesFilter(msg, criteria)).toBe(true);
  });

  it("matches from name", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { from: "Smith" };
    expect(messageMatchesFilter(msg, criteria)).toBe(true);
  });

  it("does not match wrong from", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { from: "charlie" };
    expect(messageMatchesFilter(msg, criteria)).toBe(false);
  });

  it("takes a complete address in From as exactly that sender", () => {
    const criteria: FilterCriteria = { from: "Bob@x.com" };
    expect(messageMatchesFilter(createMockParsedMessage({ fromAddress: "bob@x.com" }), criteria)).toBe(true);
    expect(messageMatchesFilter(createMockParsedMessage({ fromAddress: "notbob@x.com" }), criteria)).toBe(false);
    expect(messageMatchesFilter(createMockParsedMessage({ fromAddress: "other@y.com", fromName: "bob@x.com" }), criteria)).toBe(false);
  });

  it("matches to criteria", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { to: "bob" };
    expect(messageMatchesFilter(msg, criteria)).toBe(true);
  });

  it("does not match wrong to", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { to: "charlie" };
    expect(messageMatchesFilter(msg, criteria)).toBe(false);
  });

  it("matches subject criteria", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { subject: "project" };
    expect(messageMatchesFilter(msg, criteria)).toBe(true);
  });

  it("does not match wrong subject", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { subject: "invoice" };
    expect(messageMatchesFilter(msg, criteria)).toBe(false);
  });

  it("matches body criteria in text", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { body: "hello from" };
    expect(messageMatchesFilter(msg, criteria)).toBe(true);
  });

  it("matches hasAttachment criteria", () => {
    const msg = createMockParsedMessage({ hasAttachments: true });
    const criteria: FilterCriteria = { hasAttachment: true };
    expect(messageMatchesFilter(msg, criteria)).toBe(true);
  });

  it("does not match hasAttachment when no attachments", () => {
    const msg = createMockParsedMessage({ hasAttachments: false });
    const criteria: FilterCriteria = { hasAttachment: true };
    expect(messageMatchesFilter(msg, criteria)).toBe(false);
  });

  it("ANDs multiple criteria together", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { from: "alice", subject: "project" };
    expect(messageMatchesFilter(msg, criteria)).toBe(true);
  });

  it("fails AND when one criterion misses", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = { from: "alice", subject: "invoice" };
    expect(messageMatchesFilter(msg, criteria)).toBe(false);
  });

  it("matches with empty criteria (matches everything)", () => {
    const msg = createMockParsedMessage();
    const criteria: FilterCriteria = {};
    expect(messageMatchesFilter(msg, criteria)).toBe(true);
  });

  it("handles null fromAddress gracefully", () => {
    const msg = createMockParsedMessage({ fromAddress: null, fromName: null });
    const criteria: FilterCriteria = { from: "alice" };
    expect(messageMatchesFilter(msg, criteria)).toBe(false);
  });

  it("handles null toAddresses gracefully", () => {
    const msg = createMockParsedMessage({ toAddresses: null });
    const criteria: FilterCriteria = { to: "bob" };
    expect(messageMatchesFilter(msg, criteria)).toBe(false);
  });
});

describe("computeFilterActions", () => {
  it("returns empty result for empty actions", () => {
    const result = computeFilterActions({});
    expect(result.addLabelIds).toEqual([]);
    expect(result.removeLabelIds).toEqual([]);
    expect(result.markRead).toBe(false);
    expect(result.star).toBe(false);
  });

  it("adds label", () => {
    const actions: FilterActions = { applyLabel: "Label_123" };
    const result = computeFilterActions(actions);
    expect(result.addLabelIds).toContain("Label_123");
  });

  it("archives (removes INBOX)", () => {
    const actions: FilterActions = { archive: true };
    const result = computeFilterActions(actions);
    expect(result.removeLabelIds).toContain("INBOX");
  });

  it("trashes (adds TRASH, removes INBOX)", () => {
    const actions: FilterActions = { trash: true };
    const result = computeFilterActions(actions);
    expect(result.addLabelIds).toContain("TRASH");
    expect(result.removeLabelIds).toContain("INBOX");
  });

  it("stars (adds STARRED)", () => {
    const actions: FilterActions = { star: true };
    const result = computeFilterActions(actions);
    expect(result.addLabelIds).toContain("STARRED");
    expect(result.star).toBe(true);
  });

  it("marks as read", () => {
    const actions: FilterActions = { markRead: true };
    const result = computeFilterActions(actions);
    expect(result.markRead).toBe(true);
  });

  it("combines multiple actions", () => {
    const actions: FilterActions = {
      applyLabel: "Label_1",
      archive: true,
      star: true,
      markRead: true,
    };
    const result = computeFilterActions(actions);
    expect(result.addLabelIds).toContain("Label_1");
    expect(result.addLabelIds).toContain("STARRED");
    expect(result.removeLabelIds).toContain("INBOX");
    expect(result.markRead).toBe(true);
    expect(result.star).toBe(true);
  });
});
