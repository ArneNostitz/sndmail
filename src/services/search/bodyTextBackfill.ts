import { getDb } from "@/services/db/connection";
import { htmlToText } from "@/utils/htmlToText";

const BATCH_SIZE = 50;
const BATCH_PAUSE_MS = 100;
// The same amount of a body that the semantic index reads
const MAX_TEXT_LENGTH = 100_000;

let running = false;
let requested = false;

/**
 * Give HTML-only mail a text body, so that search can find what it says.
 *
 * Full-text search indexes `messages.body_text`, and much of a mailbox —
 * newsletters, receipts, anything a company sends — arrives with no text part.
 * Only the first line or so of those was searchable, through the snippet. The
 * update triggers put the text into the index; a mail with nothing readable in
 * it is stored as an empty string so that it is not looked at again.
 *
 * Works through small batches with pauses so the window stays responsive, and
 * returns how many messages it filled in.
 */
export async function backfillHtmlBodyText(): Promise<number> {
  if (running) {
    requested = true;
    return 0;
  }
  running = true;
  let filled = 0;
  try {
    const db = await getDb();
    do {
      requested = false;
      for (;;) {
        const rows = await db.select<{ account_id: string; id: string; body_html: string }[]>(
          `SELECT account_id, id, body_html FROM messages
           WHERE body_text IS NULL AND body_html IS NOT NULL
           ORDER BY date DESC LIMIT $1`,
          [BATCH_SIZE],
        );
        for (const row of rows) {
          await db.execute(
            `UPDATE messages SET body_text = $1
             WHERE account_id = $2 AND id = $3 AND body_text IS NULL`,
            [htmlToText(row.body_html).slice(0, MAX_TEXT_LENGTH), row.account_id, row.id],
          );
        }
        filled += rows.length;
        if (rows.length < BATCH_SIZE) break;
        await new Promise((resolve) => setTimeout(resolve, BATCH_PAUSE_MS));
      }
    } while (requested);
  } finally {
    running = false;
  }
  return filled;
}

/** Fill in what is stored now, and new mail after every sync. */
export function startBodyTextBackfill(): () => void {
  const run = () => {
    backfillHtmlBodyText().catch((err) =>
      console.error("Could not make HTML mail searchable:", err),
    );
  };
  run();
  window.addEventListener("sndmail-sync-done", run);
  return () => window.removeEventListener("sndmail-sync-done", run);
}
