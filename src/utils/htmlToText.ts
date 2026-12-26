const SKIPPED = "script, style, head, title, template, noscript";
const BREAKS =
  "br, p, div, li, tr, table, h1, h2, h3, h4, h5, h6, blockquote, section, article, header, footer, hr";
const SEPARATED = "td, th";

/**
 * The readable text of an HTML mail, for searching and for AI prompts.
 *
 * Parsed rather than stripped with a regex, so entities decode, script and
 * style contents vanish, and words in neighbouring cells or paragraphs do not
 * run together. The parsed document is inert: nothing in it loads or runs.
 */
export function htmlToText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll(SKIPPED).forEach((node) => node.remove());
  doc.querySelectorAll(BREAKS).forEach((node) => node.after("\n"));
  doc.querySelectorAll(SEPARATED).forEach((node) => node.after(" "));
  return (doc.body?.textContent ?? "")
    .replace(/[\u200b-\u200d\u2060\ufeff\u00ad\u034f]/g, "")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** What a stored message says, whichever part of it was kept. */
export function messageText(message: {
  body_text: string | null;
  body_html: string | null;
  snippet: string | null;
}): string {
  return (
    message.body_text?.trim() ||
    (message.body_html ? htmlToText(message.body_html) : "") ||
    (message.snippet ?? "").trim()
  );
}
