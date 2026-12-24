import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, waitFor } from "@testing-library/react";

const { editor } = vi.hoisted(() => ({
  editor: {
    getHTML: () => "<p>My answer</p>",
    isEmpty: false,
    commands: { setContent: vi.fn(), focus: vi.fn() },
    on: vi.fn(),
    off: vi.fn(),
  },
}));
vi.mock("@tiptap/react", () => ({ useEditor: () => editor, EditorContent: () => null }));
vi.mock("@/services/composer/pendingSend", () => ({ sendAfterUndoDelay: vi.fn(async () => {}) }));
vi.mock("@/services/db/signatures", () => ({
  getDefaultSignature: vi.fn(async () => ({ body_html: "<p>Me</p>" })),
}));
vi.mock("@/services/db/sendAsAliases", () => ({ getAliasesForAccount: vi.fn(async () => []), mapDbAlias: vi.fn() }));
vi.mock("@/services/db/connection", () => ({
  selectFirstBy: vi.fn(async () => ({
    message_id_header: "original@example.com",
    references_header: "<root@example.com>",
  })),
}));
vi.mock("@/services/ai/writingStyleService", () => ({ isAutoDraftEnabled: vi.fn(async () => false) }));

import { sendAfterUndoDelay } from "@/services/composer/pendingSend";
import type { DbMessage } from "@/services/db/messages";
import { useAccountStore } from "@/stores/accountStore";
import type { Thread } from "@/stores/threadStore";
import { InlineReply } from "./InlineReply";

describe("InlineReply", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    useAccountStore.setState({
      accounts: [{ id: "acct", email: "me@example.com", displayName: null, avatarUrl: null, isActive: true }],
    });
  });

  it("hands over the text with the send, so a cancel or refusal can give it back", async () => {
    const onSent = vi.fn();
    const messages = [
      { id: "m1", from_address: "them@example.com", to_addresses: "me@example.com", subject: "Hello" },
    ] as DbMessage[];
    render(<InlineReply thread={{ id: "t1" } as Thread} messages={messages} accountId="acct" onSent={onSent} />);
    await act(async () => {});

    act(() => {
      window.dispatchEvent(new CustomEvent("sndmail-inline-reply", { detail: { mode: "reply" } }));
    });
    fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });

    await waitFor(() => expect(sendAfterUndoDelay).toHaveBeenCalledTimes(1));
    expect(vi.mocked(sendAfterUndoDelay).mock.calls[0]![0]).toMatchObject({
      accountId: "acct",
      onSent,
      draft: {
        mode: "reply",
        to: ["them@example.com"],
        subject: "Re: Hello",
        bodyHtml: "<p>My answer</p>",
        threadId: "t1",
        inReplyToMessageId: "m1",
      },
    });
    expect(onSent).not.toHaveBeenCalled();
    const raw = atob(vi.mocked(sendAfterUndoDelay).mock.calls[0]![0].raw.replace(/-/g, "+").replace(/_/g, "/"));
    expect(raw).toContain("In-Reply-To: <original@example.com>\r\n");
    expect(raw).toContain("References: <root@example.com> <original@example.com>\r\n");
  });
});
