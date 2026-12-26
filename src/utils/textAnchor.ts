/**
 * Pointing at a piece of an email so it can be found again.
 *
 * A character offset would break the first time the body is rendered any other
 * way, and it always is: trimmed or in full, with dates turned into links,
 * with search hits marked. So the anchor is the text itself plus a little of
 * what surrounds it. Whitespace is ignored throughout, because the same words
 * carry different whitespace depending on the markup around them.
 */
export interface TextAnchor {
  /** The words as the user saw them, for display. */
  text: string;
  /** The same words with all whitespace removed, for matching. */
  exact: string;
  /** Up to CONTEXT_LENGTH characters either side, to tell repeats apart. */
  prefix: string;
  suffix: string;
  /** Set when the text is the subject line rather than part of a body. */
  field?: "subject";
  /**
   * RFC Message-ID of the mail. An IMAP message gets a new local id when it
   * moves folder, and archiving a mail must not cut its tasks loose.
   */
  rfcMessageId?: string | null;
}

/** Attribute on the marks drawn in an email; its value is the task id. */
export const TODO_MARK_ATTR = "data-sndmail-todo";

const CONTEXT_LENGTH = 32;
const IGNORED = /[\s\u200b\u00ad]/;
const SKIPPED_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "TITLE"]);

interface TextIndex {
  chars: string;
  /** For each entry of `chars`: which text node it is in, and where. */
  nodes: Text[];
  offsets: number[];
}

function stripIgnored(value: string): string {
  return value.replace(/[\s\u200b\u00ad]+/g, "");
}

function textNodes(root: Node): Text[] {
  const found: Text[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      found.push(node as Text);
    } else if (node.nodeType === 1 && !SKIPPED_TAGS.has((node as Element).tagName)) {
      for (const child of node.childNodes) walk(child);
    }
  };
  walk(root);
  return found;
}

function buildIndex(root: Node): TextIndex {
  const chars: string[] = [];
  const nodes: Text[] = [];
  const offsets: number[] = [];
  for (const node of textNodes(root)) {
    const data = node.data;
    for (let i = 0; i < data.length; i++) {
      const char = data[i]!;
      if (IGNORED.test(char)) continue;
      chars.push(char);
      nodes.push(node);
      offsets.push(i);
    }
  }
  return { chars: chars.join(""), nodes, offsets };
}

/** Describe the text a range covers, or null when it covers none. */
export function captureTextAnchor(root: Node, range: Range): TextAnchor | null {
  if (!root.contains(range.commonAncestorContainer)) return null;

  const { chars, nodes, offsets } = buildIndex(root);
  let start = -1;
  let end = -1;
  let node: Text | null = null;
  let from = 0;
  let to = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i] !== node) {
      node = nodes[i]!;
      const covered = range.intersectsNode(node);
      from = !covered ? Infinity : node === range.startContainer ? range.startOffset : 0;
      to = !covered ? 0 : node === range.endContainer ? range.endOffset : node.length;
    }
    if (offsets[i]! < from || offsets[i]! >= to) continue;
    if (start < 0) start = i;
    end = i + 1;
  }
  if (start < 0) return null;

  return {
    text: range.toString().replace(/\s+/g, " ").trim(),
    exact: chars.slice(start, end),
    prefix: chars.slice(Math.max(0, start - CONTEXT_LENGTH), start),
    suffix: chars.slice(end, end + CONTEXT_LENGTH),
  };
}

/** An anchor for the subject line, which is not part of any one body. */
export function subjectAnchor(text: string): TextAnchor {
  return { text, exact: stripIgnored(text), prefix: "", suffix: "", field: "subject" };
}

function sharedEnd(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

function sharedStart(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/** The occurrence whose surroundings match best; the first one on a tie. */
function locate(chars: string, anchor: TextAnchor): [number, number] | null {
  if (!anchor.exact) return null;
  let best = -1;
  let bestScore = -1;
  for (let at = chars.indexOf(anchor.exact); at >= 0; at = chars.indexOf(anchor.exact, at + 1)) {
    const end = at + anchor.exact.length;
    const score =
      sharedEnd(chars.slice(Math.max(0, at - CONTEXT_LENGTH), at), anchor.prefix) +
      sharedStart(chars.slice(end, end + CONTEXT_LENGTH), anchor.suffix);
    if (score > bestScore) {
      best = at;
      bestScore = score;
    }
  }
  return best < 0 ? null : [best, best + anchor.exact.length];
}

/** Whether this content still holds the anchored text. */
export function containsTextAnchor(root: Node, anchor: TextAnchor): boolean {
  return locate(buildIndex(root).chars, anchor) !== null;
}

export function clearTodoMarks(root: HTMLElement): void {
  for (const mark of root.querySelectorAll(`mark[${TODO_MARK_ATTR}]`)) {
    const parent = mark.parentNode;
    mark.replaceWith(...mark.childNodes);
    parent?.normalize();
  }
}

/**
 * Mark the text of each task in an email body. Returns how many were found.
 * Only text nodes are wrapped, so the sender's markup is left as it was.
 */
export function applyTodoMarks(
  root: HTMLElement,
  todos: readonly { id: string; anchor: TextAnchor; done?: boolean }[],
): number {
  clearTodoMarks(root);
  let found = 0;
  for (const { id, anchor, done } of todos) {
    // Rebuilt for each one: marking splits the nodes the index points into
    const index = buildIndex(root);
    const position = locate(index.chars, anchor);
    if (!position) continue;
    found++;

    const segments = new Map<Text, { from: number; to: number }>();
    for (let i = position[0]; i < position[1]; i++) {
      const node = index.nodes[i]!;
      const offset = index.offsets[i]!;
      const segment = segments.get(node);
      if (segment) segment.to = offset + 1;
      else segments.set(node, { from: offset, to: offset + 1 });
    }
    // Between the two ends everything belongs, spaces included — otherwise the
    // mark shows a gap wherever bold text or a link starts
    const parts = [...segments];
    parts.slice(1).forEach(([, segment]) => { segment.from = 0; });
    parts.slice(0, -1).forEach(([node, segment]) => { segment.to = node.length; });
    for (const [node, { from, to }] of parts) {
      const target = from > 0 ? node.splitText(from) : node;
      if (to - from < target.length) target.splitText(to - from);
      const mark = root.ownerDocument.createElement("mark");
      mark.setAttribute(TODO_MARK_ATTR, id);
      if (done) mark.setAttribute("data-done", "");
      target.replaceWith(mark);
      mark.append(target);
    }
  }
  return found;
}

/** Read an anchor back from the database, tolerating anything malformed. */
export function parseTextAnchor(json: string | null | undefined): TextAnchor | null {
  if (!json) return null;
  try {
    const value = JSON.parse(json) as Partial<TextAnchor> | null;
    if (!value || typeof value.exact !== "string" || !value.exact) return null;
    return {
      text: typeof value.text === "string" ? value.text : value.exact,
      exact: value.exact,
      prefix: typeof value.prefix === "string" ? value.prefix : "",
      suffix: typeof value.suffix === "string" ? value.suffix : "",
      ...(value.field === "subject" ? { field: "subject" as const } : {}),
      rfcMessageId: typeof value.rfcMessageId === "string" ? value.rfcMessageId : null,
    };
  } catch {
    return null;
  }
}
