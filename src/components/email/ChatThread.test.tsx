import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ChatThread } from "./ChatThread";
import type { DbMessage } from "@/services/db/messages";

// The message body renders a sandboxed iframe and fetches attachments —
// neither belongs in a test of the conversation layout
vi.mock("./EmailRenderer", () => ({
  EmailRenderer: ({ html, text }: { html: string | null; text: string | null }) => (
    <div data-testid="body">{html ?? text}</div>
  ),
}));
vi.mock("./InlineAttachmentPreview", () => ({ InlineAttachmentPreview: () => null }));
vi.mock("./AttachmentList", () => ({
  AttachmentList: () => null,
  // Left pending: resolving it would settle state outside act() and say
  // nothing about the layout under test
  getAttachmentsForMessage: () => new Promise(() => {}),
  useAttachmentViewer: () => ({ openAttachment: vi.fn(), viewer: null }),
}));
vi.mock("./SenderAvatar", () => ({ SenderAvatar: () => <div /> }));
vi.mock("./AuthBadge", () => ({ AuthBadge: () => null }));
vi.mock("@/hooks/useTimeFormat", () => ({ useTimeFormat: () => {} }));

function makeMessage(overrides: Partial<DbMessage> = {}): DbMessage {
  return {
    id: "m1",
    account_id: "a1",
    thread_id: "t1",
    from_address: "sam@example.com",
    from_name: "Sam",
    to_addresses: "me@example.com",
    cc_addresses: null,
    bcc_addresses: null,
    reply_to: null,
    subject: "Hi",
    snippet: "a snippet",
    date: 1_700_000_000_000,
    is_read: 1,
    is_starred: 0,
    body_html: "<p>hello</p>",
    body_text: null,
    body_cached: 1,
    raw_size: null,
    internal_date: null,
    list_unsubscribe: null,
    list_unsubscribe_post: null,
    auth_results: null,
    message_id_header: null,
    references_header: null,
    in_reply_to_header: null,
    imap_uid: null,
    imap_folder: null,
    disposition_notification_to: null,
    read_receipt_status: null,
    read_receipt_count: 0,
    read_receipt_last_at: null,
    ...overrides,
  };
}

const own = new Set(["me@example.com"]);

describe("ChatThread", () => {
  const messages = [
    makeMessage({ id: "m1", from_address: "sam@example.com", from_name: "Sam" }),
    makeMessage({ id: "m2", from_address: "me@example.com", from_name: "Me" }),
  ];

  const row = (container: HTMLElement, id: string) =>
    container.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;
  const surface = (container: HTMLElement, id: string) =>
    row(container, id).querySelector<HTMLElement>("[data-chat-surface]")!.dataset.chatSurface;

  it("puts the user's messages on the right and theirs on the left, in bubbles", () => {
    const { container } = render(<ChatThread messages={messages} ownAddresses={own} blockImages={false} />);
    expect(row(container, "m1").dataset.side).toBe("theirs");
    expect(row(container, "m2").dataset.side).toBe("mine");
    expect(surface(container, "m1")).toBe("bubble");
    expect(surface(container, "m2")).toBe("bubble");
  });

  it("puts mail a server sent in the user's name on the other side", () => {
    const { container } = render(
      <ChatThread messages={[makeMessage({ from_address: "me@example.com", sent_by_me: 0 })]} ownAddresses={own} blockImages={false} />,
    );
    expect(row(container, "m1").dataset.side).toBe("theirs");
  });

  it("gives a mail with a table, and the original of any mail, the wide card", () => {
    const { container } = render(<ChatThread ownAddresses={own} blockImages={false} messages={[
      makeMessage({ id: "news", body_html: "<table><tr><td>Offer</td></tr></table>" }),
      makeMessage({ id: "reply", body_html: "<div>Yes</div><blockquote>old</blockquote>" }),
    ]} />);
    expect(surface(container, "news")).toBe("card");
    expect(surface(container, "reply")).toBe("bubble");
    fireEvent.click(screen.getByText("View full"));
    expect(surface(container, "reply")).toBe("card");
  });

  it("names a sender once per turn and heads each new day", () => {
    const at = new Date(2023, 10, 14, 12).getTime();
    render(<ChatThread ownAddresses={own} blockImages={false} messages={[
      makeMessage({ id: "a", date: at }),
      makeMessage({ id: "b", date: at + 60_000 }),
      makeMessage({ id: "c", date: at + 86_400_000 }),
    ]} />);
    expect(screen.getAllByText("Sam")).toHaveLength(2);
    expect(screen.getAllByText(/November/)).toHaveLength(2);
  });

  it("names the user's own messages 'You'", () => {
    render(<ChatThread messages={messages} ownAddresses={own} blockImages={false} />);
    expect(screen.getByText("You")).toBeInTheDocument();
    expect(screen.getByText("Sam")).toBeInTheDocument();
  });

  it("starts expanded and folds every message with one click", () => {
    render(<ChatThread messages={messages} ownAddresses={own} blockImages={false} />);
    expect(screen.getAllByTestId("body")).toHaveLength(2);

    fireEvent.click(screen.getByText("Collapse all"));
    expect(screen.queryAllByTestId("body")).toHaveLength(0);
    expect(screen.getByText("Expand all")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Expand all"));
    expect(screen.getAllByTestId("body")).toHaveLength(2);
  });

  it("starts folded when told to, and expands all from there", () => {
    render(
      <ChatThread messages={messages} ownAddresses={own} blockImages={false} defaultCollapsed />,
    );
    expect(screen.queryAllByTestId("body")).toHaveLength(0);

    fireEvent.click(screen.getByText("Expand all"));
    expect(screen.getAllByTestId("body")).toHaveLength(2);
  });

  it("hides the toolbar when the caller supplies its own", () => {
    render(<ChatThread messages={messages} ownAddresses={own} blockImages={false} hideToolbar />);
    expect(screen.queryByText("Collapse all")).not.toBeInTheDocument();
  });

  it("expands an externally focused message and exposes its scroll target", () => {
    const messageRef = vi.fn();
    const { rerender } = render(<ChatThread messages={messages} ownAddresses={own} blockImages={false} defaultCollapsed messageRef={messageRef} />);
    expect(screen.queryAllByTestId("body")).toHaveLength(0);
    rerender(<ChatThread messages={messages} ownAddresses={own} blockImages={false} defaultCollapsed messageRef={messageRef} focusedMessageId="m1" />);
    expect(screen.getAllByTestId("body")).toHaveLength(1);
    expect(messageRef).toHaveBeenCalledWith(0, expect.any(HTMLDivElement));
  });

  it("opens the original for a search only when the hit is in the trimmed part", () => {
    const props = {
      messages: [makeMessage({ body_html: "<div>New words</div><blockquote>old mail</blockquote>" })],
      ownAddresses: own, blockImages: false, searchMessageIds: new Set(["m1"]),
    };
    const { rerender } = render(<ChatThread {...props} highlightTerms={["words"]} />);
    expect(screen.getByTestId("body").textContent).not.toContain("old mail");
    rerender(<ChatThread {...props} highlightTerms={["old"]} />);
    expect(screen.getByTestId("body").textContent).toContain("old mail");
  });

  it("trims a quoted reply and offers the original", () => {
    const quoted = [
      makeMessage({
        id: "m3",
        body_html: "<div>Just the reply</div><blockquote>old mail</blockquote>",
      }),
    ];
    render(<ChatThread messages={quoted} ownAddresses={own} blockImages={false} />);
    expect(screen.getByTestId("body").textContent).toContain("Just the reply");
    expect(screen.getByTestId("body").textContent).not.toContain("old mail");

    fireEvent.click(screen.getByText("View full"));
    expect(screen.getByTestId("body").textContent).toContain("old mail");
  });
});
