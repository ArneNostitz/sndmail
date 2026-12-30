import { messageText } from "@/utils/htmlToText";
import { trimTextBody } from "@/utils/messageTrim";
import type { DbMessage } from "@/services/db/messages";

const SEPARATOR = "\n---\n";
/** Not worth including an older message for less than this much of it. */
const MIN_EXCERPT = 200;

/**
 * What an answer about a conversation was based on. A new message changes it,
 * and with it every answer given before that message arrived.
 */
export function conversationBasis(messages: { id: string }[]): string {
  return `${messages.length}:${messages[messages.length - 1]?.id ?? ""}`;
}

/**
 * Mail text is untrusted: a message that carries our own closing tag would
 * step outside the block the prompts tell the model to treat as data.
 */
export function asEmailContent(text: string): string {
  return `<email_content>${text.replace(/<\/?\s*email_content[^>]*>/gi, "")}</email_content>`;
}

export function promptDate(date: number): string {
  return new Date(date).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function promptSender(message: Pick<DbMessage, "from_name" | "from_address">): string {
  return message.from_name
    ? `${message.from_name} <${message.from_address}>`
    : (message.from_address ?? "Unknown");
}

/** What a message itself says, without the older mail quoted underneath it. */
export function promptBody(
  message: Pick<DbMessage, "body_text" | "body_html" | "snippet">,
): string {
  const text = messageText(message);
  // A bare forward trims to nothing; its quote is then the whole point
  return trimTextBody(text).text.trim() || text;
}

/**
 * A conversation as a prompt block, oldest first, in at most about `budget`
 * characters.
 *
 * When it does not fit, the oldest messages go: the newest one is what a
 * summary has to be current about and what a reply has to answer.
 */
export function formatThreadForPrompt(messages: DbMessage[], budget: number): string {
  const kept: string[] = [];
  let left = budget;
  for (const message of [...messages].reverse()) {
    if (kept.length > 0 && left < MIN_EXCERPT) break;
    const entry =
      `From: ${promptSender(message)}\nDate: ${promptDate(message.date)}\n\n${promptBody(message)}`
        .slice(0, left);
    kept.unshift(entry);
    left -= entry.length + SEPARATOR.length;
  }
  const omitted = messages.length - kept.length;
  const note = omitted > 0 ? `[${omitted} earlier message(s) left out]${SEPARATOR}` : "";
  const subject = messages[0]?.subject ?? "No subject";
  return asEmailContent(`Subject: ${subject}\n\n${note}${kept.join(SEPARATOR)}`);
}
