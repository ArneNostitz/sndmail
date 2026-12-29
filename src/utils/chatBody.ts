/**
 * Getting a mail body ready to sit in a chat bubble.
 *
 * `messageTrim` removes what the sender did not write (quotes, marked
 * signatures). This goes one step further, for the chat view only: the closing
 * formula and the contact block under it go too, and the body is judged on
 * whether it is a message at all or a designed mail that needs its own layout.
 */
import type { TrimResult } from "./messageTrim";

/** Closings nobody means as content: they and all that follows are cut. */
const CLOSING =
  /^(?:(?:(?:with\s+)?(?:kind(?:est)?|best|warm(?:est)?|many)\s+regards|regards|all the best|best wishes|yours(?:\s+(?:sincerely|faithfully|truly))?|sincerely(?:\s+yours)?|(?:mit\s+)?(?:freundlichen|besten|herzlichen|lieben|sch[oö]nen|vielen)\s+(?:gr(?:ü|ue)(?:ß|ss)en)|(?:freundliche|beste|herzliche|liebe|sch[oö]ne|viele)\s+gr(?:ü|ue)(?:ß|ss)e|hochachtungsvoll|mfg|lg|vg|bg|cordialement|bien (?:à vous|cordialement)|saludos(?: cordiales)?|un saludo|cordiali saluti|distinti saluti))(?![\p{L}\p{N}])/iu;
/** What may share the closing's line: punctuation and a name, never a sentence. */
const CLOSING_REST = /^[\s,.!–-]*(?:\p{Lu}[\p{L}.'’-]*\s*){0,3}[\s,.!]*$/u;
/** "Best," alone. With a word after it, it is as likely the start of a name. */
const BARE_CLOSING = /^best\s*,$/i;
/** Thanks are worth reading, so the line stays and only the name under it goes. */
const THANKS = /^(?:many thanks|thanks(?: a lot| so much| again)?|thank you(?: very much| so much)?|cheers|danke(?: dir| ihnen)?|vielen dank|besten dank|merci|gracias|grazie)\s*,$/i;
const NAME_LINE = /^(?:\p{Lu}[\p{L}.'’-]*\s*){1,3}$/u;
const POSTSCRIPT = /^p\.?\s?s\b/i;
const DISCLAIMER = /confidential|vertraulich|intended (?:only |solely )?for|think before you print|disclaimer|haftungsausschluss/i;

/**
 * Where the sign-off starts: the index of the first line to drop, or -1.
 *
 * Many mails close with nothing but the sender's own name, so a line that is
 * exactly that counts as well.
 *
 * Errs towards keeping. Anything under the closing that reads like a sentence
 * or a postscript means the mail goes on, and nothing is cut.
 */
export function findSignOff(lines: readonly string[], senderName?: string | null): number {
  const fullName = senderName?.trim().toLowerCase() ?? "";
  const ownNames = new Set([fullName, fullName.split(/\s+/)[0]!].filter((name) => name.length > 1));
  const text = lines.map((line) => line.replace(/[\s\u00a0]+/g, " ").trim());
  let hasContent = false;
  for (let i = 0; i < text.length; i++) {
    const line = text[i]!;
    if (!line) continue;
    if (hasContent) {
      const closing = CLOSING.exec(line);
      const drops = ownNames.has(line.replace(/[.,!]+$/, "").toLowerCase()) || BARE_CLOSING.test(line) || (!!closing && CLOSING_REST.test(line.slice(closing[0].length)));
      const after = text.slice(i + 1).filter(Boolean);
      const thanks = THANKS.test(line) && !!after[0] && NAME_LINE.test(after[0]);
      if ((drops || thanks) && isContactBlock(after)) return drops ? i : i + 1;
    }
    hasContent = true;
  }
  return -1;
}

function isContactBlock(lines: string[]): boolean {
  if (lines.some((line) => POSTSCRIPT.test(line))) return false;
  const legal = lines.findIndex((line) => DISCLAIMER.test(line));
  const block = legal < 0 ? lines : lines.slice(0, legal);
  return block.length <= 15 && block.every((line) =>
    line.length <= 100 && !line.endsWith("?") && !(line.length > 45 && /[.!]$/.test(line)));
}

const BLOCKS = new Set([
  "ADDRESS", "ARTICLE", "BLOCKQUOTE", "CENTER", "DD", "DIV", "DL", "DT", "H1", "H2", "H3", "H4",
  "H5", "H6", "HR", "LI", "OL", "P", "PRE", "SECTION", "TABLE", "TBODY", "TD", "TR", "UL",
]);

/** Signature wrappers `messageTrim` leaves alone, because Outlook and Apple Mail reuse them loosely. */
const SIGNATURE_WRAPPERS = "#Signature, #signature, #ms-outlook-mobile-signature, #AppleMailSignature";

interface Line { text: string; nodes: Text[] }

/** The body as the reader sees it, line by line, with the text nodes behind each line. */
function visibleLines(root: Node): Line[] {
  const lines: Line[] = [{ text: "", nodes: [] }];
  const newLine = () => {
    if (lines[lines.length - 1]!.nodes.length > 0) lines.push({ text: "", nodes: [] });
  };
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const line = lines[lines.length - 1]!;
      line.text += (node as Text).data;
      line.nodes.push(node as Text);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const { tagName } = node as Element;
    if (tagName === "STYLE" || tagName === "SCRIPT") return;
    if (tagName === "BR") return newLine();
    const block = BLOCKS.has(tagName);
    if (block) newLine();
    node.childNodes.forEach(walk);
    if (block) newLine();
  };
  walk(root);
  return lines;
}

/** Drop the closing formula and contact block from an already trimmed body. */
export function dropSignOff(result: TrimResult, senderName?: string | null): TrimResult {
  if (result.empty) return result;
  if (result.html) {
    const body = parseBody(result.html);
    if (!body) return result;
    let removed = false;
    for (const wrapper of body.querySelectorAll(SIGNATURE_WRAPPERS)) {
      const parent = wrapper.parentNode;
      const next = wrapper.nextSibling;
      wrapper.remove();
      if (isBlank(body)) parent?.insertBefore(wrapper, next);
      else removed = true;
    }
    const lines = visibleLines(body);
    const cut = findSignOff(lines.map((line) => line.text), senderName);
    const first = lines[cut]?.nodes[0];
    if (first) {
      const range = body.ownerDocument.createRange();
      range.setStartBefore(first);
      range.setEnd(body, body.childNodes.length);
      range.deleteContents();
      removed = true;
    }
    return removed ? { ...result, html: body.innerHTML, trimmed: true } : result;
  }
  const lines = (result.text ?? "").split(/\r?\n/);
  const cut = findSignOff(lines, senderName);
  return cut < 0 ? result : { ...result, text: lines.slice(0, cut).join("\n").trimEnd(), trimmed: true };
}

export interface ChatBody {
  html: string;
  /** A designed mail (newsletter, table, pictures from the web): it keeps its own look on a wide card. */
  designed: boolean;
}

/** Strip what only adds empty space, and say whether the rest fits a bubble. */
export function chatBody(html: string): ChatBody {
  const body = parseBody(html);
  if (!body) return { html, designed: true };

  for (const img of body.querySelectorAll("img")) {
    const emoji = img.getAttribute("data-emoji");
    const tiny = [img.getAttribute("width"), img.getAttribute("height"), img.style.width, img.style.height]
      .some((size) => !!size && !size.endsWith("%") && parseFloat(size) <= 2);
    if (emoji) img.replaceWith(emoji);
    // A tracking pixel shows nothing, but would ask to load images
    else if (tiny) img.remove();
  }

  const designed = !!body.querySelector("table, video, button, input, img[src^='http' i], img[src^='//'], img[srcset]")
    || [...body.querySelectorAll<HTMLElement>("div, section, center, p")].some(paintsBlock);
  if (designed) return { html, designed };

  trimEdge(body, "firstChild");
  trimEdge(body, "lastChild");
  return { html: body.innerHTML, designed };
}

function paintsBlock(el: HTMLElement): boolean {
  if (/url\(/i.test(el.style.backgroundImage) || /url\(/i.test(el.style.background)) return true;
  const color = el.style.backgroundColor.replace(/\s+/g, "").toLowerCase();
  return !!color && !/^(?:transparent|white|#fff|#ffffff|rgb\(255,255,255\)|inherit|initial|unset|none|var\(.*|rgba\(.*,0(?:\.0+)?\))$/.test(color);
}

function parseBody(html: string): HTMLElement | null {
  if (typeof DOMParser === "undefined") return null;
  return new DOMParser().parseFromString(html, "text/html").body;
}

function isBlank(node: Node): boolean {
  if (node.nodeType === Node.ELEMENT_NODE && ((node as Element).matches("img, hr") || (node as Element).querySelector("img"))) return false;
  if (node.nodeType === Node.COMMENT_NODE) return true;
  return (node.textContent ?? "").replace(/[\s\u00a0\u200b\ufeff]/g, "") === "";
}

/** Remove empty lines and wrappers from one end of the body, however deep they sit. */
function trimEdge(root: Node, side: "firstChild" | "lastChild"): void {
  let node = root[side];
  while (node) {
    if (isBlank(node)) {
      node.parentNode!.removeChild(node);
      node = root[side];
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      return trimEdge(node, side);
    } else {
      return;
    }
  }
}
