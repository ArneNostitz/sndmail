/**
 * Ask before a delete that the user cannot easily undo.
 *
 * Trashing one or a few conversations is routine and stays silent — Gmail's
 * Trash holds them for 30 days. A large sweep is asked about because it is
 * usually a mis-selection, and a permanent delete is always asked about
 * because nothing brings it back.
 */
export const BULK_DELETE_CONFIRM_THRESHOLD = 10;

export async function confirmDelete(
  count: number,
  permanent: boolean,
  noun: "conversation" | "email" = "conversation",
): Promise<boolean> {
  if (count <= 0) return false;
  if (!permanent && count < BULK_DELETE_CONFIRM_THRESHOLD) return true;

  const subject =
    count === 1 ? `this ${noun}` : `these ${count} ${noun}s`;
  const message = permanent
    ? `Permanently delete ${subject}? You can undo it for a few seconds, then it is gone.`
    : `Move ${subject} to Trash?`;

  return ask(message, permanent, permanent ? "Delete permanently" : `Delete ${noun}s`);
}

/**
 * Deleting everything one sender wrote in a folder is always asked about: the
 * mail is mostly not on screen, so the count is what shows its size.
 */
export function confirmDeleteFromSender(
  sender: string,
  count: number,
  folder: string,
  permanent: boolean,
  isOwnAddress: boolean,
): Promise<boolean> {
  const emails = count === 1 ? "the 1 email" : `all ${count} emails`;
  return ask(
    (permanent
      ? `Permanently delete ${emails} from ${sender} in ${folder}? You can undo it for a few seconds, then it is gone.`
      : `Move ${emails} from ${sender} in ${folder} to Trash? Other folders, emails sent to this address and replies from others are not touched.`)
      + (isOwnAddress ? "\n\nThis is one of your own addresses, so emails you sent from it are included." : ""),
    permanent,
    "Delete all from sender",
  );
}

/** Deleting a person covers every folder, and what the user wrote stays. */
export function confirmDeletePerson(person: string, count: number, replies: number): Promise<boolean> {
  const emails = count === 1 ? "the 1 email" : `all ${count} emails`;
  return ask(
    `Move ${emails} from ${person} to Trash, in all folders and mailboxes? `
      + (replies > 0 ? `The ${replies === 1 ? "email" : `${replies} emails`} you sent them and emails from others stay.` : "Emails from others stay."),
    false,
    "Delete all from this person",
  );
}

async function ask(message: string, permanent: boolean, title: string): Promise<boolean> {
  try {
    const { confirm } = await import("@tauri-apps/plugin-dialog");
    return await confirm(message, {
      title,
      kind: "warning",
      okLabel: permanent ? "Delete permanently" : "Move to Trash",
      cancelLabel: "Cancel",
    });
  } catch (err) {
    // No dialog means no informed consent — leave the mail alone
    console.error("Could not show the delete confirmation:", err);
    return false;
  }
}
