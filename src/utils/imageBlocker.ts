/**
 * Utility functions for blocking/restoring remote images in email HTML.
 * Preserves data: and cid: URIs. The blocking itself is enforced by the email
 * frame's CSP (emailFramePolicy.ts), not by the rewriting here.
 */

/**
 * Strip remote images from HTML by moving src to data-blocked-src.
 * Also strips remote url() references in inline styles.
 */
export function stripRemoteImages(html: string): string {
  // Replace <img src="http..."> with data-blocked-src
  let result = html.replace(
    /(<img\b[^>]*?)(\ssrc\s*=\s*)(["'])(https?:\/\/[^"']*)\3/gi,
    '$1 data-blocked-src=$3$4$3 src=$3$3',
  );

  // Replace background-image: url(http...) in inline styles
  result = result.replace(
    /url\(\s*(["']?)(https?:\/\/[^)"']*)\1\s*\)/gi,
    'url($1$1)',
  );

  return result;
}

/**
 * Restore previously blocked remote images by moving data-blocked-src back to src.
 */
export function restoreRemoteImages(html: string): string {
  return html.replace(
    /(<img\b[^>]*?)\sdata-blocked-src\s*=\s*(["'])(https?:\/\/[^"']*)\2([^>]*?)\ssrc\s*=\s*(["'])\5/gi,
    '$1 src=$2$3$2$4',
  );
}

const REMOTE_URL = /^\s*(?:https?:)?\/\//i;
// A bare "//" after a comma is left out: it turns up inside base64 data URIs
const REMOTE_SRCSET = /(?:^|,)\s*https?:\/\/|(?:^|,\s+)\s*\/\//i;
const REMOTE_CSS = /(?:url\(|image-set\(|@import)\s*["']?\s*(?:https?:)?\/\//i;

/**
 * Whether the HTML would fetch an image (or other media) from the network, i.e.
 * whether there is something for "Load images" to reveal. Links do not count.
 */
export function hasRemoteImages(html: string): boolean {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return Array.from(doc.querySelectorAll("*")).some((el) => {
    const tag = el.localName;
    const urls: (string | null)[] = [el.getAttribute("background")];
    if (["img", "source", "video", "audio", "input"].includes(tag)) urls.push(el.getAttribute("src"));
    if (tag === "video") urls.push(el.getAttribute("poster"));
    if (tag === "image" || tag === "feImage") urls.push(el.getAttribute("href"), el.getAttribute("xlink:href"));
    return urls.some((url) => REMOTE_URL.test(url ?? ""))
      || REMOTE_SRCSET.test(el.getAttribute("srcset") ?? "")
      || REMOTE_CSS.test(el.getAttribute("style") ?? "")
      || (tag === "style" && REMOTE_CSS.test(el.textContent ?? ""));
  });
}
