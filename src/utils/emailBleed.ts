/** Total height of full-width blocks under `root` that paint a background. */
function paintedHeight(root: Element, left: number, right: number): number {
  let total = 0;
  for (const el of root.children) {
    const rect = el.getBoundingClientRect();
    if (rect.height === 0 || rect.left > left + 1 || rect.right < right - 1) continue;
    total += paintsBackground(el) ? rect.height : paintedHeight(el, left, right);
  }
  return total;
}

function paintsBackground(el: Element): boolean {
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);
  if (!style) return false;
  if (style.backgroundImage && style.backgroundImage !== "none") return true;
  const color = style.backgroundColor.replace(/\s+/g, "");
  // White is what the pane already looks like: many ordinary mails set it on
  // a wrapper, and their text still needs its margin.
  return !!color && color !== "transparent" && !/,0\)$/.test(color) && color !== "rgb(255,255,255)";
}

/**
 * Let a mail that brings its own backdrop reach the edges of the pane.
 *
 * The body's padding keeps ordinary text off the edge, but around a designed
 * mail it cut the backdrop into a box with a white frame. Measured with the
 * padding on, so the answer depends only on the mail and the pane's width.
 */
export function fitEmailPadding(doc: Document): void {
  const { body } = doc;
  body.style.removeProperty("padding");
  const style = doc.defaultView?.getComputedStyle(body);
  const rect = body.getBoundingClientRect();
  if (!style || rect.width === 0) return;
  const inset = (value: string) => parseFloat(value) || 0;
  const left = rect.left + inset(style.paddingLeft);
  const right = rect.right - inset(style.paddingRight);
  const height = rect.height - inset(style.paddingTop) - inset(style.paddingBottom);
  if (height > 0 && paintedHeight(body, left, right) >= height / 2) body.style.padding = "0";
}
