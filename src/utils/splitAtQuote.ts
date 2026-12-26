// The line sndMail writes above the mail a reply or forward carries along
const QUOTE_START = /^\s*(?:On\s[\s\S]{6,240}?\bwrote:|-{3,}\s*Forwarded message)/;

/**
 * Separate what the user is writing from the mail quoted beneath it, so a
 * rewrite touches only their own words and never the other person's.
 */
export function splitAtQuote(html: string): { own: string; quote: string } {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  const blocks = [...body.childNodes];
  const start = blocks.findIndex((node) => QUOTE_START.test(node.textContent ?? ""));
  if (start === -1) return { own: html, quote: "" };

  const serialize = (nodes: ChildNode[]) => {
    const holder = document.createElement("div");
    holder.append(...nodes.map((node) => node.cloneNode(true)));
    return holder.innerHTML;
  };
  return { own: serialize(blocks.slice(0, start)), quote: serialize(blocks.slice(start)) };
}
