import { sanitizeHtml } from "./sanitize";

const OPENING =
  '<div style="margin-top:16px;border-top:1px solid #e5e5e5;padding-top:12px">';

export function appendSignature(bodyHtml: string, signatureHtml: string): string {
  if (!signatureHtml) return bodyHtml;
  return `${bodyHtml}${OPENING}${sanitizeHtml(signatureHtml)}</div>`;
}

/**
 * The body as it was typed, without the block `appendSignature` added.
 *
 * Needed when a finished message goes back into the composer, which appends
 * the signature again on send. The editor never emits a styled `div`, so the
 * first one found is ours.
 */
export function stripSignature(html: string): string {
  const start = html.indexOf(OPENING);
  return start === -1 ? html : html.slice(0, start);
}
