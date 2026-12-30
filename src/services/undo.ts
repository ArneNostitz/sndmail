import { getActiveLabel, getSelectedThreadId, navigateToThread } from "@/router/navigate";
import { useThreadStore } from "@/stores/threadStore";
import { useUndoStore } from "@/stores/undoStore";
import { wakeBackgroundWorker } from "@/services/worker/workerClient";
import { inPool } from "@/utils/pool";
import { doneText, type RowNote } from "@/utils/rowNote";

/*
 * Undo works by waiting. The mail leaves the list and the local database is
 * changed at once, but the server is only told after UNDO_MS. Until then undo
 * is a purely local affair, so it is the same for Gmail and IMAP (where a move
 * gives a message a new id and there would be no way back), for one mail and
 * for a whole selection, and even for a permanent delete.
 *
 * Every waiting change also sits in `pending_operations`: sync leaves those
 * threads alone, and if sndMail quits in the meantime the queue carries them
 * out on the next start.
 */

/** How long an action can be taken back. */
export const UNDO_MS = 8000;

/** Server changes running at once, as for any bulk action. */
const COMMIT_CONCURRENCY = 6;

export interface UndoStep {
  accountId: string;
  threadId: string;
  /** Tell the server. Reports its own failures. */
  commit: () => Promise<void>;
  /** Put the local state back. */
  restore: () => Promise<void>;
}

type State = "open" | "committed" | "undone";

/** Everything one press of a button or key did. */
export class UndoGroup {
  readonly id = crypto.randomUUID();
  state: State = "open";
  readonly steps: UndoStep[] = [];
  private offered = false;
  /** The conversation that was open, to go back to it */
  private readonly opened = getSelectedThreadId();
  private readonly label = getActiveLabel();

  constructor(private readonly text: string) {}

  async add(step: UndoStep): Promise<void> {
    // A big selection can still be adding steps when time is up or undo comes
    if (this.state === "undone") return step.restore();
    if (this.state === "committed") return enqueueCommit([step]);
    this.steps.push(step);
    if (this.offered) return;
    this.offered = true;
    open.push(this);
    useUndoStore.getState().offer({ id: this.id, text: this.text });
    this.timer = setTimeout(() => void this.commit(), UNDO_MS);
  }

  private timer: ReturnType<typeof setTimeout> | undefined;

  private close(state: State) {
    this.state = state;
    clearTimeout(this.timer);
    const i = open.indexOf(this);
    if (i !== -1) open.splice(i, 1);
    useUndoStore.getState().withdraw(this.id);
  }

  commit(): Promise<void> {
    if (this.state !== "open") return committing;
    this.close("committed");
    return enqueueCommit(this.steps);
  }

  async undo(): Promise<void> {
    if (this.state !== "open") return;
    this.close("undone");
    const threadIds = [...new Set(this.steps.map((s) => s.threadId))];
    useThreadStore.getState().cancelThreadRemoval(threadIds);
    // Newest first: a Gmail move is two changes to one conversation
    for (const step of [...this.steps].reverse()) await step.restore();

    window.dispatchEvent(new Event("sndmail-messages-deleted"));
    window.dispatchEvent(new Event("sndmail-undone"));
    window.dispatchEvent(new Event("sndmail-sync-done"));
    catchUp();
    if (this.opened && threadIds.includes(this.opened) && getActiveLabel() === this.label) {
      navigateToThread(this.opened);
    }
  }
}

/** Groups that can still be undone, newest last. */
const open: UndoGroup[] = [];

/** Commits run in the order they were made, so two on one mail cannot cross. */
let committing: Promise<void> = Promise.resolve();

function enqueueCommit(steps: UndoStep[]): Promise<void> {
  const byThread = new Map<string, UndoStep[]>();
  for (const step of steps) {
    const key = `${step.accountId}\n${step.threadId}`;
    byThread.set(key, [...(byThread.get(key) ?? []), step]);
  }
  committing = committing.then(() =>
    inPool([...byThread.values()], COMMIT_CONCURRENCY, async (own) => {
      for (const step of own) await step.commit();
    }, ([step], err) => console.error("Delayed action failed for thread", step?.threadId, err)),
  ).then(catchUp);
  return committing;
}

/** Mail that came in for a waiting conversation was put off; fetch it now. */
function catchUp() {
  void wakeBackgroundWorker().catch(() => {});
}

/** Start something the user can take back. It is offered once a step is in. */
export function undoable(note: RowNote, count = 1, unit?: string): UndoGroup {
  return new UndoGroup(doneText(note, count, unit));
}

/** Take back the newest action, or the one named. */
export async function undoLast(id?: string): Promise<void> {
  await (id ? open.find((g) => g.id === id) : open[open.length - 1])?.undo();
}

/**
 * Another change is about to go straight to the server for this conversation:
 * what is still waiting has to get there first.
 */
export async function commitWaiting(accountId: string, threadId: string): Promise<void> {
  const waiting = open.filter((g) =>
    g.steps.some((s) => s.accountId === accountId && s.threadId === threadId));
  for (const group of waiting) await group.commit();
}

/** Tell the server about everything that is still waiting. */
export async function commitAll(): Promise<void> {
  for (const group of [...open]) void group.commit();
  await committing;
}
