import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useComposerStore } from "@/stores/composerStore";
import { startAutoSave, stopAutoSave, cancelAutoSave } from "./draftAutoSave";
import { createDraft, updateDraft, deleteDraft } from "@/services/emailActions";
import { useUIStore } from "@/stores/uiStore";

// Mock emailActions instead of getGmailClient
vi.mock("@/services/emailActions", () => ({
  createDraft: vi.fn().mockResolvedValue({ success: true, data: { draftId: "draft-1" } }),
  updateDraft: vi.fn().mockResolvedValue({ success: true }),
  deleteDraft: vi.fn().mockResolvedValue({ success: true }),
}));
const execute = vi.hoisted(() => vi.fn(async () => ({ rowsAffected: 1 })));
vi.mock("@/services/db/connection", () => ({ getDb: async () => ({ execute }), selectFirstBy: vi.fn() }));
vi.mock("@/services/db/sendAsAliases", () => ({ getAliasesForAccount: vi.fn(async () => []) }));

import { createMockAccountStoreState } from "@/test/mocks";

vi.mock("@/stores/accountStore", () => ({
  useAccountStore: {
    getState: () => createMockAccountStoreState({
      accounts: [{ id: "account-1", email: "test@example.com" }],
    }),
  },
}));

describe("draftAutoSave", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    useUIStore.setState({ isOnline: true });
    useComposerStore.setState({
      isOpen: true,
      mode: "new",
      to: ["recipient@example.com"],
      cc: [],
      bcc: [],
      subject: "Test",
      bodyHtml: "<p>Hello</p>",
      threadId: null,
      inReplyToMessageId: null,
      showCcBcc: false,
      draftId: null,
      pendingSends: [],
      needsSave: false,
      attachments: [],
      lastSavedAt: null,
      isSaving: false,
      signatureHtml: "",
      signatureId: null,
    });
  });

  afterEach(() => {
    cancelAutoSave();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("starts and stops without error", () => {
    startAutoSave("account-1");
    stopAutoSave();
  });

  it("triggers save after debounce when body changes", async () => {
    startAutoSave("account-1");

    // Simulate a body change
    useComposerStore.getState().setBodyHtml("<p>Updated</p>");

    // Before debounce, draft should not be saved
    expect(useComposerStore.getState().draftId).toBeNull();

    // Advance past debounce
    await vi.advanceTimersByTimeAsync(3500);

    // Draft should now be saved
    expect(useComposerStore.getState().draftId).toBe("draft-1");
    expect(useComposerStore.getState().lastSavedAt).not.toBeNull();
  });

  it("saves a restored message without waiting for an edit", async () => {
    useComposerStore.setState({ needsSave: true });
    startAutoSave("account-1");
    await vi.advanceTimersByTimeAsync(3500);
    expect(useComposerStore.getState().draftId).toBe("draft-1");
  });

  it("does not save when composer is closed", async () => {
    startAutoSave("account-1");

    useComposerStore.setState({ isOpen: false });
    useComposerStore.getState().setSubject("Changed");

    await vi.advanceTimersByTimeAsync(3500);

    expect(useComposerStore.getState().draftId).toBeNull();
  });

  const built = (raw: string) => atob(raw.replace(/-/g, "+").replace(/_/g, "/"));
  const type = (subject: string) => useComposerStore.getState().setSubject(subject);

  it("keeps Cc and Bcc in the draft", async () => {
    startAutoSave("account-1");
    useComposerStore.getState().setCc(["cc@example.com"]);
    useComposerStore.getState().setBcc(["bcc@example.com"]);
    await vi.advanceTimersByTimeAsync(3500);
    const mime = built(vi.mocked(createDraft).mock.calls[0]![1]);
    expect(mime).toContain("Cc: cc@example.com");
    expect(mime).toContain("Bcc: bcc@example.com");
  });

  it("saves the last edits when the composer closes inside the delay", async () => {
    startAutoSave("account-1");
    type("Last words");
    useComposerStore.getState().closeComposer();
    stopAutoSave();
    await vi.advanceTimersByTimeAsync(0);
    expect(createDraft).toHaveBeenCalledTimes(1);
    expect(built(vi.mocked(createDraft).mock.calls[0]![1])).toContain("Subject: Last words");
    expect(useComposerStore.getState().draftId).toBeNull();
  });

  it("does not save on close after a send or discard", async () => {
    startAutoSave("account-1");
    type("Gone");
    cancelAutoSave();
    useComposerStore.getState().closeComposer();
    await vi.advanceTimersByTimeAsync(3500);
    expect(createDraft).not.toHaveBeenCalled();
  });

  it("removes a draft whose create was still on its way when the mail was sent", async () => {
    let finish!: (value: unknown) => void;
    vi.mocked(createDraft).mockReturnValueOnce(new Promise((r) => { finish = r as never; }) as never);
    startAutoSave("account-1");
    type("Racing");
    await vi.advanceTimersByTimeAsync(3500);
    cancelAutoSave();
    finish({ success: true, data: { draftId: "late" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(deleteDraft).toHaveBeenCalledWith("account-1", "late");
    expect(useComposerStore.getState().draftId).toBeNull();
  });

  it("waits for a create in flight before saving again, then updates it", async () => {
    let finish!: (value: unknown) => void;
    vi.mocked(createDraft).mockReturnValueOnce(new Promise((r) => { finish = r as never; }) as never);
    startAutoSave("account-1");
    type("One");
    await vi.advanceTimersByTimeAsync(3500);
    type("Two");
    useComposerStore.getState().closeComposer();
    finish({ success: true, data: { draftId: "d1" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(createDraft).toHaveBeenCalledTimes(1);
    expect(updateDraft).toHaveBeenCalledWith("account-1", "d1", expect.any(String), undefined);
  });

  it("offline, creates nothing until the connection is back, then once", async () => {
    useUIStore.setState({ isOnline: false });
    startAutoSave("account-1");
    type("One");
    await vi.advanceTimersByTimeAsync(3500);
    type("Two");
    await vi.advanceTimersByTimeAsync(3500);
    expect(createDraft).not.toHaveBeenCalled();

    useUIStore.setState({ isOnline: true });
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(3500);
    expect(createDraft).toHaveBeenCalledTimes(1);
    expect(built(vi.mocked(createDraft).mock.calls[0]![1])).toContain("Subject: Two");
  });

  it("replaces a queued create instead of queuing a second", async () => {
    vi.mocked(createDraft).mockResolvedValueOnce({ success: true, queued: true });
    startAutoSave("account-1");
    type("One");
    await vi.advanceTimersByTimeAsync(3500);
    expect(execute).not.toHaveBeenCalled();
    type("Two");
    await vi.advanceTimersByTimeAsync(3500);
    expect(execute).toHaveBeenCalledWith(
      expect.stringContaining("DELETE FROM pending_operations"),
      [vi.mocked(createDraft).mock.calls[0]![1]],
    );
    expect(createDraft).toHaveBeenCalledTimes(2);
  });
});
