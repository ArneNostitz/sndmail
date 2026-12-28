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

/** Senders named one by one in a question; a longer list would outgrow the screen. */
const MAX_SENDERS_NAMED = 12;

/**
 * Deleting everything a sender wrote in a folder is always asked about: the
 * mail is mostly not on screen, so the count is what shows its size. `counts`
 * has the number of emails by address.
 */
export function confirmDeleteFromSender(
  counts: Map<string, number>,
  folder: string,
  permanent: boolean,
  isOwnAddress: boolean,
): Promise<boolean> {
  const count = [...counts.values()].reduce((sum, n) => sum + n, 0);
  const emails = count === 1 ? "the 1 email" : `all ${count} emails`;
  const one = counts.size === 1;
  const sender = one ? [...counts.keys()][0]! : `${counts.size} senders`;
  const bySize = [...counts].sort((a, b) => b[1] - a[1]);
  const names = bySize.slice(0, MAX_SENDERS_NAMED).map(([address, n]) => `${n} from ${address}`);
  if (bySize.length > names.length) names.push(`and ${bySize.length - names.length} more senders`);
  return ask(
    (permanent
      ? `Permanently delete ${emails} from ${sender} in ${folder}? You can undo it for a few seconds, then it is gone.`
      : `Move ${emails} from ${sender} in ${folder} to Trash? Other folders, emails sent to ${one ? "this address" : "these addresses"} and replies from others are not touched.`)
      + (one ? "" : `\n\n${names.join("\n")}`)
      + (isOwnAddress ? `\n\n${one ? "This is" : "One of these is"} one of your own addresses, so emails you sent from it are included.` : ""),
    permanent,
    one ? "Delete all from sender" : "Delete all from these senders",
  );
}

/** Deleting a person covers the folder on screen, and what the user wrote stays. */
export function confirmDeletePerson(person: string, count: number, folder: string, replies: number): Promise<boolean> {
  const emails = count === 1 ? "the 1 email" : `all ${count} emails`;
  return ask(
    `Move ${emails} from ${person} in ${folder} to Trash? `
      + (replies > 0 ? "Other folders, your replies and emails from others are not touched." : "Other folders and emails from others are not touched."),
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
