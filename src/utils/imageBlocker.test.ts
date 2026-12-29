import { describe, it, expect } from "vitest";
import { stripRemoteImages, restoreRemoteImages, hasRemoteImages } from "./imageBlocker";

describe("stripRemoteImages", () => {
  it("blocks remote http images", () => {
    const html = '<img src="http://tracker.example.com/pixel.gif" />';
    const result = stripRemoteImages(html);
    expect(result).toContain('data-blocked-src="http://tracker.example.com/pixel.gif"');
    // The original src should be replaced with empty string
    expect(result).toContain('src=""');
    // Make sure original src= with URL is gone (not counting the data-blocked-src)
    expect(result.replace(/data-blocked-src="[^"]*"/g, "")).not.toContain('src="http://');
  });

  it("blocks remote https images", () => {
    const html = '<img src="https://cdn.example.com/image.png" alt="photo" />';
    const result = stripRemoteImages(html);
    expect(result).toContain('data-blocked-src="https://cdn.example.com/image.png"');
  });

  it("preserves data: URIs", () => {
    const html = '<img src="data:image/png;base64,iVBOR..." />';
    const result = stripRemoteImages(html);
    expect(result).toBe(html);
  });

  it("preserves cid: URIs", () => {
    const html = '<img src="cid:image001@example.com" />';
    const result = stripRemoteImages(html);
    expect(result).toBe(html);
  });

  it("handles multiple images", () => {
    const html = '<img src="https://a.com/1.png" /><img src="https://b.com/2.png" />';
    const result = stripRemoteImages(html);
    expect(result).toContain('data-blocked-src="https://a.com/1.png"');
    expect(result).toContain('data-blocked-src="https://b.com/2.png"');
  });

  it("handles single-quoted src", () => {
    const html = "<img src='https://cdn.example.com/img.jpg' />";
    const result = stripRemoteImages(html);
    expect(result).toContain("data-blocked-src='https://cdn.example.com/img.jpg'");
  });

  it("handles HTML with no images", () => {
    const html = "<p>Hello world</p>";
    const result = stripRemoteImages(html);
    expect(result).toBe(html);
  });

  it("strips url() in inline CSS", () => {
    const html = '<div style="background-image: url(https://tracker.com/bg.png)">text</div>';
    const result = stripRemoteImages(html);
    expect(result).not.toContain("https://tracker.com/bg.png");
  });
});

describe("restoreRemoteImages", () => {
  it("restores blocked images", () => {
    const original = '<img src="https://cdn.example.com/image.png" alt="photo" />';
    const blocked = stripRemoteImages(original);
    const restored = restoreRemoteImages(blocked);
    expect(restored).toContain('src="https://cdn.example.com/image.png"');
    expect(restored).not.toContain("data-blocked-src");
  });

  it("handles HTML with no blocked images", () => {
    const html = '<img src="data:image/png;base64,abc" />';
    const result = restoreRemoteImages(html);
    expect(result).toBe(html);
  });
});

describe("hasRemoteImages", () => {
  it.each([
    '<img src="https://a.com/p.gif">',
    '<img src="//a.com/p.gif">',
    '<div style="background:url(&quot;https://a.com/p.gif&quot;)">x</div>',
    "<div style=\"background-image: url('https://a.com/p.gif')\">x</div>",
    '<img srcset="https://a.com/1.png 1x, https://a.com/2.png 2x">',
    '<picture><source srcset="https://a.com/p.webp"><img src="data:image/png;base64,abc"></picture>',
    '<table background="https://a.com/bg.png"></table>',
    '<input type="image" src="https://a.com/b.png">',
    '<video poster="https://a.com/p.jpg"></video>',
    '<style>.a { background: url(https://a.com/p.gif) }</style><p>x</p>',
    '<svg><image href="https://a.com/p.gif"></image></svg>',
  ])("detects %s", (html) => {
    expect(hasRemoteImages(html)).toBe(true);
  });

  it.each([
    "",
    '<a href="https://a.com/page">https://a.com/page</a>',
    "<p>Use url(https://a.com) or src=\"https://a.com/x.png\"</p>",
    '<img src="data:image/png;base64,abc">',
    '<img srcset="data:image/png;base64,//abc 1x">',
    '<img src="cid:image001@example.com">',
    '<div style="background:url(data:image/png;base64,abc)">x</div>',
  ])("ignores %s", (html) => {
    expect(hasRemoteImages(html)).toBe(false);
  });
});
