/**
 * What is happening to a mail, said on its row in the list while the row
 * leaves. A row that only faded looked the same whether the mail was archived,
 * moved or deleted.
 */
export type RowNoteKind = "archive" | "trash" | "delete" | "spam" | "move" | "snooze";

export interface RowNote {
  kind: RowNoteKind;
  text: string;
}

export const ARCHIVE_NOTE: RowNote = { kind: "archive", text: "Archiving" };
export const TRASH_NOTE: RowNote = { kind: "trash", text: "Moving to Trash" };
export const DELETE_NOTE: RowNote = { kind: "delete", text: "Deleting permanently" };
export const DISCARD_NOTE: RowNote = { kind: "delete", text: "Deleting draft" };
export const SPAM_NOTE: RowNote = { kind: "spam", text: "Moving to Spam" };
export const SNOOZE_NOTE: RowNote = { kind: "snooze", text: "Snoozing" };

/** Part of a conversation goes to Trash; the row itself may stay. */
export function trashSomeNote(emails: number): RowNote {
  return { kind: "trash", text: `Moving ${emails} email${emails === 1 ? "" : "s"} to Trash` };
}

const SYSTEM_NOTES: Record<string, RowNote> = {
  INBOX: { kind: "move", text: "Moving to Inbox" },
  TRASH: TRASH_NOTE,
  SPAM: SPAM_NOTE,
  STARRED: { kind: "move", text: "Moving to Starred" },
  SENT: { kind: "move", text: "Moving to Sent" },
  DRAFT: { kind: "move", text: "Moving to Drafts" },
  SNOOZED: SNOOZE_NOTE,
};

/** A move, named after the folder as the sidebar shows it. */
export function moveNote(
  folderId: string,
  labels: readonly { id: string; name: string }[] = [],
): RowNote {
  const system = SYSTEM_NOTES[folderId];
  if (system) return system;
  // An unknown IMAP folder still has a readable last path segment
  const name = labels.find((l) => l.id === folderId)?.name
    ?? folderId.split(/[/.]/).filter(Boolean).pop()
    ?? folderId;
  return { kind: "move", text: `Moving to ${name}` };
}

/** The same, once it is done: "3 conversations moved to Trash". */
export function doneText(note: RowNote, count: number, unit = "conversation"): string {
  const what = count === 1 ? unit[0]!.toUpperCase() + unit.slice(1) : `${count} ${unit}s`;
  if (note.kind === "archive") return `${what} archived`;
  if (note.kind === "delete") return `${what} deleted permanently`;
  return `${what} ${note.text.replace(/^Moving/, "moved")}`;
}
