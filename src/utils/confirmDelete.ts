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
    ? `Permanently delete ${subject}? This cannot be undone.`
    : `Move ${subject} to Trash?`;

  return ask(message, permanent, permanent ? "Delete permanently" : `Delete ${noun}s`);
}

/**
 * Deleting everything one sender wrote is always asked about: the mail is
 * mostly not on screen, so the count is the only thing that shows its size.
 */
export function confirmDeleteFromSender(
  sender: string,
  count: number,
  isOwnAddress: boolean,
): Promise<boolean> {
  const emails = count === 1 ? "the 1 email" : `all ${count} emails`;
  return ask(
    `Move ${emails} from ${sender} to Trash? Emails sent to this address and replies from others stay.`
      + (isOwnAddress ? "\n\nThis is one of your own addresses, so emails you sent from it are included." : ""),
    false,
    "Delete all from sender",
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
