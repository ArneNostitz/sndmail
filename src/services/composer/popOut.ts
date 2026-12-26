import { emitTo } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow, WebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { ComposerAttachment, ComposerDraft } from "@/stores/composerStore";

/*
 * Moving a message into its own window. It travels as an event, not in the URL,
 * which cannot hold attachments:
 *   new window -> opener   ready
 *   opener -> new window   the draft
 *   new window -> opener   received
 */
const READY = "composer-ready";
const DRAFT = "composer-handoff";
const RECEIVED = "composer-received";
const TIMEOUT_MS = 20_000;

/** A `File` does not survive serialisation; it is rebuilt from the content. */
type Handoff = Omit<ComposerDraft, "attachments"> & {
  attachments: Omit<ComposerAttachment, "file">[];
};

async function expectEvent<T>(event: string, accept: (payload: T) => boolean = () => true) {
  let resolve: (payload: T) => void;
  const arrived = new Promise<T>((r) => { resolve = r; });
  const unlisten = await getCurrentWebviewWindow().listen<T>(event, (e) => {
    if (accept(e.payload)) resolve(e.payload);
  });
  return { arrived, unlisten };
}

function deadline() {
  let timer: ReturnType<typeof setTimeout>;
  let fail: (err: Error) => void;
  const passed = new Promise<never>((_, reject) => {
    fail = reject;
    timer = setTimeout(() => reject(new Error("The other window did not respond")), TIMEOUT_MS);
  });
  // Raced against below; on its own it must not count as unhandled
  passed.catch(() => {});
  return { passed, fail: (err: Error) => fail(err), clear: () => clearTimeout(timer) };
}

/**
 * Open a composer window and give it the message.
 *
 * @param takeDraft read once the window can take it; null calls the move off
 * @returns true once the new window has it, and only then may the caller let go
 */
export async function popOutComposer(
  title: string,
  takeDraft: () => Promise<ComposerDraft | null>,
): Promise<boolean> {
  const label = `compose-${Date.now()}`;
  const fromNewWindow = (payload: { label: string }) => payload.label === label;
  const ready = await expectEvent(READY, fromNewWindow);
  const received = await expectEvent(RECEIVED, fromNewWindow);
  const limit = deadline();
  let win: WebviewWindow | null = null;
  try {
    const opener = getCurrentWebviewWindow().label;
    win = new WebviewWindow(label, {
      url: `index.html?compose=true&from=${opener}`,
      title,
      width: 700,
      height: 650,
      center: true,
    });
    void win.once("tauri://error", (e) => limit.fail(new Error(String(e.payload))));

    await Promise.race([ready.arrived, limit.passed]);
    const draft = await takeDraft();
    if (!draft) {
      await win.close();
      return false;
    }
    const handoff: Handoff = {
      ...draft,
      attachments: draft.attachments.map(({ file: _, ...rest }) => rest),
    };
    await emitTo(label, DRAFT, handoff);
    await Promise.race([received.arrived, limit.passed]);
    return true;
  } catch (err) {
    await win?.close().catch(() => {});
    throw err;
  } finally {
    limit.clear();
    ready.unlisten();
    received.unlisten();
  }
}

/** In the new window: ask `opener` for the message. */
export async function receiveDraft(opener: string): Promise<ComposerDraft> {
  const incoming = await expectEvent<Handoff>(DRAFT);
  const limit = deadline();
  try {
    await emitTo(opener, READY, { label: getCurrentWebviewWindow().label });
    const handoff = await Promise.race([incoming.arrived, limit.passed]);
    return {
      ...handoff,
      attachments: handoff.attachments.map((a) => {
        const bytes = Uint8Array.from(atob(a.content), (c) => c.charCodeAt(0));
        return { ...a, file: new File([bytes], a.filename, { type: a.mimeType }) };
      }),
    };
  } finally {
    limit.clear();
    incoming.unlisten();
  }
}

/** In the new window: the opener may now close its composer. */
export function confirmDraftReceived(opener: string): Promise<void> {
  return emitTo(opener, RECEIVED, { label: getCurrentWebviewWindow().label });
}
