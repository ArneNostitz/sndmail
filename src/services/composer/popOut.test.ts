import { beforeEach, describe, expect, it, vi } from "vitest";

const bus = vi.hoisted(() => ({
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
  sent: [] as { target: string; event: string; payload: unknown }[],
  closed: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/event", () => ({
  emitTo: vi.fn(async (target: string, event: string, payload: unknown) => {
    bus.sent.push({ target, event, payload });
  }),
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    label: "main",
    listen: async (event: string, handler: (e: { payload: unknown }) => void) => {
      bus.handlers.set(event, handler);
      return () => bus.handlers.delete(event);
    },
  }),
  WebviewWindow: class {
    once = vi.fn(async () => () => {});
    close = bus.closed;
  },
}));

import type { ComposerDraft } from "@/stores/composerStore";
import { popOutComposer, receiveDraft } from "./popOut";

const draft: ComposerDraft = {
  mode: "reply",
  to: ["a@example.com"],
  cc: [],
  bcc: [],
  subject: "Re: Hi",
  bodyHtml: "<p>x</p>",
  threadId: "t1",
  inReplyToMessageId: "m1",
  originalRecipients: ["me@example.com"],
  fromEmail: null,
  accountId: "acct",
  draftId: null,
  attachments: [
    { id: "1", file: new File(["hello"], "a.txt"), filename: "a.txt", mimeType: "text/plain", size: 5, content: btoa("hello") },
  ],
  requestReadReceipt: true,
};
const fire = (event: string, payload: unknown) => bus.handlers.get(event)!({ payload });
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("popOut", () => {
  beforeEach(() => {
    bus.handlers.clear();
    bus.sent = [];
    vi.clearAllMocks();
  });

  it("reports success only once the new window says it has the draft", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1);
    const takeDraft = vi.fn(async () => draft);
    let done: boolean | undefined;
    const moving = popOutComposer("t", takeDraft).then((moved) => { done = moved; });
    await tick();
    expect(takeDraft).not.toHaveBeenCalled();

    fire("composer-ready", { label: "compose-other" });
    await tick();
    expect(takeDraft).not.toHaveBeenCalled();
    fire("composer-ready", { label: "compose-1" });
    await tick();
    const handoff = bus.sent[0]!;
    expect(handoff.event).toBe("composer-handoff");
    expect(handoff.payload).toMatchObject({ requestReadReceipt: true, originalRecipients: ["me@example.com"] });
    expect(done).toBeUndefined();

    fire("composer-received", { label: handoff.target });
    await moving;
    expect(done).toBe(true);
  });

  it("rebuilds the attachments on the receiving side", async () => {
    const receiving = receiveDraft("main");
    await tick();
    expect(bus.sent[0]).toMatchObject({ target: "main", event: "composer-ready" });
    const { file: _, ...attachment } = draft.attachments[0]!;
    fire("composer-handoff", { ...draft, attachments: [attachment] });
    const received = await receiving;
    expect(received.attachments[0]!.file.size).toBe(5);
    expect(received.attachments[0]!.content).toBe(btoa("hello"));
  });
});
