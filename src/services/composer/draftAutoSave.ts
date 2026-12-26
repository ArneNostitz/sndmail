import { useComposerStore, type ComposerState } from "@/stores/composerStore";
import {
  createDraft as createDraftAction,
  updateDraft as updateDraftAction,
  deleteDraft as deleteDraftAction,
} from "@/services/emailActions";
import { getDb } from "@/services/db/connection";
import { resolveReplyHeaders, resolveSenderName } from "./outgoingHeaders";
import { buildRawEmail } from "@/utils/emailBuilder";
import { useAccountStore } from "@/stores/accountStore";
import { useUIStore } from "@/stores/uiStore";
import { reportError } from "@/stores/toastStore";

/** One message in one mailbox, as far as saving it goes. */
interface Session {
  composeSession: number;
  accountId: string;
  /** Set once a save returned an id, even if the composer has closed since. */
  draftId: string | null;
  /** The create waiting in the offline queue, which has no id yet. */
  queuedRaw: string | null;
  /** There are edits no save has taken. */
  dirty: boolean;
  /** Sent, scheduled or discarded: nothing may bring the draft back. */
  cancelled: boolean;
  /** Saves run one after another, so two can never both create the draft. */
  saving: Promise<void>;
}

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let unsubscribe: (() => void) | null = null;
let session: Session | null = null;

const DEBOUNCE_MS = 3000;

function newSession(composeSession: number, accountId: string): Session {
  return {
    composeSession,
    accountId,
    draftId: null,
    queuedRaw: null,
    dirty: false,
    cancelled: false,
    saving: Promise.resolve(),
  };
}

async function removeQueuedCreate(target: Session): Promise<void> {
  if (!target.queuedRaw) return;
  const db = await getDb();
  await db.execute(
    "DELETE FROM pending_operations WHERE operation_type = 'createDraft' AND status = 'pending' AND instr(params, $1) > 0",
    [target.queuedRaw],
  );
  target.queuedRaw = null;
}

function isBlank(state: ComposerState): boolean {
  return (
    (!state.bodyHtml || state.bodyHtml === "<p></p>") &&
    !state.subject &&
    state.to.length + state.cc.length + state.bcc.length + state.attachments.length === 0
  );
}

/** @param closing the composer is going away, so this is the last chance */
async function persist(target: Session, state: ComposerState, closing: boolean): Promise<void> {
  if (target.cancelled) return;
  const accountId = target.accountId;
  const account = useAccountStore.getState().accounts.find((a) => a.id === accountId);
  if (!account) return;

  const draftId = target.draftId ?? state.draftId;
  // Don't save empty drafts
  if (!draftId && isBlank(state)) return;
  // A queued create returns no id, so every further save would queue another
  // copy. Wait for the connection, or for the composer to close.
  if (!draftId && !closing && !useUIStore.getState().isOnline) {
    target.dirty = true;
    return;
  }

  const shown = () => {
    const now = useComposerStore.getState();
    return now.isOpen && now.composeSession === target.composeSession;
  };
  target.dirty = false;
  if (shown()) state.setIsSaving(true);

  try {
    // The chosen identity, so reopening the draft keeps the sender
    const from = state.fromEmail ?? account.email;
    const raw = buildRawEmail({
      from,
      fromName: await resolveSenderName(accountId, from, account),
      to: state.to.length > 0 ? state.to : [""],
      cc: state.cc.length > 0 ? state.cc : undefined,
      bcc: state.bcc.length > 0 ? state.bcc : undefined,
      subject: state.subject,
      htmlBody: state.bodyHtml,
      ...(await resolveReplyHeaders(accountId, state.mode, state.inReplyToMessageId)),
      threadId: state.threadId ?? undefined,
      attachments: state.attachments.length > 0
        ? state.attachments.map((a) => ({
            filename: a.filename,
            mimeType: a.mimeType,
            content: a.content,
          }))
        : undefined,
    });

    if (!draftId) await removeQueuedCreate(target);
    if (target.cancelled) return;

    const threadId = state.threadId ?? undefined;
    const result = draftId
      ? await updateDraftAction(accountId, draftId, raw, threadId)
      : await createDraftAction(accountId, raw, threadId);
    if (!result.success) throw new Error(result.error ?? "The server refused the draft");

    // IMAP replaces a draft under a new id
    const savedId = (result.data as { draftId?: string } | undefined)?.draftId;
    if (result.queued && !draftId) target.queuedRaw = raw;
    if (savedId) target.draftId = savedId;

    // Sent or discarded while this save was on its way
    if (target.cancelled) {
      await removeQueuedCreate(target);
      if (savedId && savedId !== draftId) await deleteDraftAction(accountId, savedId);
      return;
    }

    if (shown()) {
      if (savedId) state.setDraftId(savedId);
      state.setLastSavedAt(Date.now());
    }
  } catch (err) {
    if (target.cancelled) return;
    target.dirty = true;
    reportError("Draft not saved", err);
  } finally {
    if (shown()) state.setIsSaving(false);
  }
}

function save(target: Session, state: ComposerState, closing = false): void {
  target.saving = target.saving
    .then(() => persist(target, state, closing))
    .catch((err) => console.error("Failed to auto-save draft:", err));
}

function clearTimer(): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = null;
}

function scheduleSave(): void {
  if (!session) return;
  session.dirty = true;
  clearTimer();
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    const state = useComposerStore.getState();
    if (session && state.isOpen && state.composeSession === session.composeSession) {
      save(session, state);
    }
  }, DEBOUNCE_MS);
}

function handleOnline(): void {
  if (session?.dirty) scheduleSave();
}

/**
 * Start watching composerStore changes and auto-saving drafts.
 */
export function startAutoSave(accountId: string): void {
  stopAutoSave();
  const { composeSession, needsSave } = useComposerStore.getState();
  const previous = session?.composeSession === composeSession && !session.cancelled ? session : null;
  if (previous?.accountId === accountId) {
    session = previous;
  } else {
    session = newSession(composeSession, accountId);
    session.dirty = previous?.dirty ?? false;
  }

  if (needsSave || session.dirty) scheduleSave();
  window.addEventListener("online", handleOnline);

  // Subscribe to store changes — trigger debounced save on any field change
  unsubscribe = useComposerStore.subscribe(
    (state, prevState) => {
      // The message being watched is closing or being replaced: what was typed
      // since the last save exists only in prevState
      if (prevState.isOpen && (!state.isOpen || state.composeSession !== prevState.composeSession)) {
        clearTimer();
        if (session?.dirty && session.composeSession === prevState.composeSession) {
          save(session, prevState, true);
        }
        if (state.isOpen) session = newSession(state.composeSession, accountId);
      }
      if (!state.isOpen) return;
      // Only save when content-relevant fields change
      if (
        state.bodyHtml !== prevState.bodyHtml ||
        state.subject !== prevState.subject ||
        state.to !== prevState.to ||
        state.cc !== prevState.cc ||
        state.bcc !== prevState.bcc ||
        state.attachments !== prevState.attachments
      ) {
        scheduleSave();
      }
    },
  );
}

/**
 * Stop watching. A save already on its way still finishes.
 */
export function stopAutoSave(): void {
  clearTimer();
  window.removeEventListener("online", handleOnline);
  unsubscribe?.();
  unsubscribe = null;
}

/** Stop, and wait for a save on its way, so the draft's id is known. */
export async function finishAutoSave(): Promise<void> {
  stopAutoSave();
  await session?.saving;
}

/**
 * Stop for good, before sending, scheduling or discarding. A save still on its
 * way removes whatever draft it creates.
 */
export function cancelAutoSave(): void {
  stopAutoSave();
  const ended = session;
  session = null;
  if (!ended) return;
  ended.cancelled = true;
  removeQueuedCreate(ended).catch((err) => console.warn("Could not drop the queued draft:", err));
}
