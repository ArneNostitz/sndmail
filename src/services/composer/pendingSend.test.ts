import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/emailActions", () => ({
  sendEmail: vi.fn(async () => ({ success: true })),
  archiveThread: vi.fn(async () => ({ success: true })),
  deleteDraft: vi.fn(async () => ({ success: true })),
}));
vi.mock("@/services/db/contacts", () => ({ upsertContact: vi.fn(async () => {}) }));
vi.mock("@/services/db/settings", () => ({ getSetting: vi.fn(async () => "5") }));

import { archiveThread, deleteDraft, sendEmail } from "@/services/emailActions";
import { upsertContact } from "@/services/db/contacts";
import { useComposerStore, type ComposerDraft } from "@/stores/composerStore";
import { useToastStore } from "@/stores/toastStore";
import { useUIStore } from "@/stores/uiStore";
import { restoreMessage, sendAfterUndoDelay } from "./pendingSend";

const draft = (over: Partial<ComposerDraft> = {}): ComposerDraft => ({
  mode: "reply",
  to: ["them@example.com"],
  cc: [],
  bcc: ["hidden@example.com"],
  subject: "Re: Hello",
  bodyHtml: "<p>My answer</p>",
  threadId: "t1",
  inReplyToMessageId: "m1",
  originalRecipients: [],
  fromEmail: "alias@example.com",
  accountId: "acct",
  draftId: "d1",
  attachments: [],
  requestReadReceipt: true,
  ...over,
});
const composer = () => useComposerStore.getState();
const toasts = () => useToastStore.getState().toasts.map((t) => t.title);

describe("pendingSend", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    composer().closeComposer();
    useComposerStore.setState({ pendingSends: [] });
    useToastStore.getState().clear();
    useUIStore.setState({ sendAndArchive: true });
  });
  afterEach(() => vi.useRealTimers());

  it("sends both of two messages sent within the delay", async () => {
    await sendAfterUndoDelay({ accountId: "acct", raw: "one", draft: draft() });
    await vi.advanceTimersByTimeAsync(2500);
    await sendAfterUndoDelay({ accountId: "acct", raw: "two", draft: draft() });
    expect(composer().pendingSends).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(5000);

    expect(vi.mocked(sendEmail).mock.calls.map((c) => c[1])).toEqual(["one", "two"]);
    expect(composer().pendingSends).toHaveLength(0);
  });

  it("cancelling one gives its text back and leaves the other alone", async () => {
    await sendAfterUndoDelay({ accountId: "acct", raw: "one", draft: draft({ bodyHtml: "<p>One</p>" }) });
    await sendAfterUndoDelay({ accountId: "acct", raw: "two", draft: draft() });
    composer().pendingSends[0]!.cancel();
    await vi.advanceTimersByTimeAsync(6000);

    expect(vi.mocked(sendEmail).mock.calls.map((c) => c[1])).toEqual(["two"]);
    expect(composer()).toMatchObject({
      isOpen: true,
      bodyHtml: "<p>One</p>",
      bcc: ["hidden@example.com"],
      fromEmail: "alias@example.com",
      draftId: "d1",
      requestReadReceipt: true,
      needsSave: true,
    });
  });

  it("sends once when Send now is pressed", async () => {
    await sendAfterUndoDelay({ accountId: "acct", raw: "one", draft: draft() });
    composer().pendingSends[0]!.skip();
    await vi.advanceTimersByTimeAsync(6000);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("a refused message is reported and given back, and nothing is cleaned up", async () => {
    vi.mocked(sendEmail).mockResolvedValueOnce({ success: false, error: "550 no such user" });
    const onSent = vi.fn();
    await sendAfterUndoDelay({ accountId: "acct", raw: "one", draft: draft(), onSent });
    await vi.advanceTimersByTimeAsync(5000);

    expect(useToastStore.getState().toasts[0]).toMatchObject({ title: "Email not sent", detail: "550 no such user" });
    expect(composer().bodyHtml).toBe("<p>My answer</p>");
    expect(onSent).not.toHaveBeenCalled();
    expect(deleteDraft).not.toHaveBeenCalled();
    expect(archiveThread).not.toHaveBeenCalled();
  });

  it("a failing after-send step is not reported as an unsent message", async () => {
    vi.mocked(upsertContact).mockRejectedValue(new Error("locked"));
    const onSent = vi.fn();
    await sendAfterUndoDelay({ accountId: "acct", raw: "one", draft: draft(), onSent });
    await vi.advanceTimersByTimeAsync(5000);

    expect(onSent).toHaveBeenCalled();
    expect(deleteDraft).toHaveBeenCalledWith("acct", "d1");
    expect(archiveThread).toHaveBeenCalled();
    expect(toasts()).toEqual([]);
    expect(composer().isOpen).toBe(false);
  });

  it("does not overwrite a message being written, and opens each kept one in turn", async () => {
    composer().openComposer({ bodyHtml: "<p>Busy</p>" });
    restoreMessage(draft({ bodyHtml: "<p>One</p>" }));
    restoreMessage(draft({ bodyHtml: "<p>Two</p>" }));
    expect(composer().bodyHtml).toBe("<p>Busy</p>");

    composer().closeComposer();
    await vi.advanceTimersByTimeAsync(400);
    expect(composer().bodyHtml).toBe("<p>One</p>");

    composer().closeComposer();
    await vi.advanceTimersByTimeAsync(400);
    expect(composer().bodyHtml).toBe("<p>Two</p>");

    composer().closeComposer();
    await vi.advanceTimersByTimeAsync(400);
    expect(composer().isOpen).toBe(false);
  });
});
