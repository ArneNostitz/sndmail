import { archiveThread, deleteDraft, sendEmail } from "@/services/emailActions";
import { upsertContact } from "@/services/db/contacts";
import { getSetting } from "@/services/db/settings";
import { useComposerStore, type ComposerDraft } from "@/stores/composerStore";
import { useUIStore } from "@/stores/uiStore";
import { notify, reportError } from "@/stores/toastStore";

/** Outlasts the composer's 200ms closing transition. */
const REOPEN_DELAY_MS = 300;

const waiting: ComposerDraft[] = [];
let unsubscribe: (() => void) | null = null;

/**
 * Put a message that did not go out back in front of the user.
 *
 * If another message is being written it is left alone: this one waits and
 * opens as soon as the composer closes. It is never offered through a toast
 * button, because dismissing the toast would lose the text.
 */
export function restoreMessage(draft: ComposerDraft): void {
  if (!useComposerStore.getState().isOpen) {
    useComposerStore.getState().openComposer({ ...draft, needsSave: true });
    return;
  }

  waiting.push(draft);
  notify(
    "warning",
    "Your unsent message is kept",
    `"${draft.subject || "(no subject)"}" opens when you close the message you are writing.`,
    null,
  );
  unsubscribe ??= useComposerStore.subscribe((state, prev) => {
    if (prev.isOpen && !state.isOpen) setTimeout(openNextWaiting, REOPEN_DELAY_MS);
  });
}

function openNextWaiting(): void {
  // Something else was opened in the meantime; its closing brings us back here
  if (useComposerStore.getState().isOpen) return;
  const next = waiting.shift();
  if (waiting.length === 0) {
    unsubscribe?.();
    unsubscribe = null;
  }
  if (next) useComposerStore.getState().openComposer({ ...next, needsSave: true });
}

export interface PendingSendRequest {
  accountId: string;
  /** The built MIME message, base64url encoded. */
  raw: string;
  /** What to reopen if the send is cancelled or refused. */
  draft: ComposerDraft;
  /** Called once the message was accepted, by the server or by the offline queue. */
  onSent?: () => void;
}

/**
 * Send a message after the undo delay.
 *
 * Every message has its own timer. They used to share one, so a second reply
 * inside the delay cleared the first reply's timer, or the reverse, and one of
 * the two never left.
 */
export async function sendAfterUndoDelay(request: PendingSendRequest): Promise<void> {
  const setting = await getSetting("undo_send_delay_seconds");
  const durationMs = parseInt(setting ?? "5", 10) * 1000;
  const id = crypto.randomUUID();
  const store = useComposerStore.getState();

  const start = () => {
    clearTimeout(timer);
    useComposerStore.getState().removePendingSend(id);
    void deliver(request);
  };
  const timer = setTimeout(start, durationMs);

  store.addPendingSend({
    id,
    subject: request.draft.subject,
    deadline: Date.now() + durationMs,
    durationMs,
    skip: start,
    cancel: () => {
      clearTimeout(timer);
      useComposerStore.getState().removePendingSend(id);
      restoreMessage(request.draft);
    },
  });
}

async function deliver({ accountId, raw, draft, onSent }: PendingSendRequest): Promise<void> {
  const threadId = draft.threadId ?? undefined;
  try {
    const result = await sendEmail(accountId, raw, threadId);
    // A refusal is returned, not thrown
    if (!result.success) throw new Error(result.error ?? "The server refused the message");
  } catch (err) {
    reportError("Email not sent", err);
    restoreMessage(draft);
    return;
  }

  // The message is out. Nothing below may report it as unsent.
  onSent?.();
  const cleanUp: Promise<unknown>[] = [...draft.to, ...draft.cc, ...draft.bcc].map((address) =>
    upsertContact(address, null),
  );
  if (draft.draftId) cleanUp.push(deleteDraft(accountId, draft.draftId));
  if (threadId && useUIStore.getState().sendAndArchive) {
    cleanUp.push(archiveThread(accountId, threadId, []));
  }
  for (const outcome of await Promise.allSettled(cleanUp)) {
    if (outcome.status === "rejected") console.warn("After-send step failed:", outcome.reason);
  }
}
