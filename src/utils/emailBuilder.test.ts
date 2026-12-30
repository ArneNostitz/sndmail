import { describe, it, expect } from "vitest";
import { buildRawEmail, readBuiltEmail } from "./emailBuilder";

describe("emailBuilder", () => {
  it("builds a basic email", () => {
    const raw = buildRawEmail({
      from: "sender@example.com",
      to: ["recipient@example.com"],
      subject: "Test Subject",
      htmlBody: "<p>Hello World</p>",
    });

    // Should be base64url encoded
    expect(raw).toBeTruthy();
    expect(raw).not.toContain("+");
    expect(raw).not.toContain("/");
    expect(raw).not.toContain("=");

    // Decode to verify structure
    const decoded = decodeBase64Url(raw);
    expect(decoded).toContain("From: sender@example.com");
    expect(decoded).toContain("To: recipient@example.com");
    expect(decoded).toContain("Subject: Test Subject");
    expect(decoded).toContain("MIME-Version: 1.0");
    expect(decoded).toContain("multipart/alternative");
    expect(decoded).toContain("Content-Transfer-Encoding: quoted-printable");
    expect(decoded).toContain("<p>Hello World</p>");
  });

  const build = (over: Partial<Parameters<typeof buildRawEmail>[0]> = {}) =>
    decodeBase64Url(
      buildRawEmail({
        from: "sender@example.com",
        to: ["to@example.com"],
        subject: "Test",
        htmlBody: "<p>Hi</p>",
        ...over,
      }),
    );

  it("sends long non-ASCII bodies as quoted-printable in short CRLF lines", () => {
    const htmlBody = `<p>${"Grüße = 你好 ".repeat(200)}</p>\n<p>trailing </p> \nend`;
    const decoded = build({ htmlBody });

    for (const line of decoded.slice(decoded.indexOf("\r\n\r\n")).split("\r\n")) {
      expect(line.length).toBeLessThanOrEqual(76);
      expect(line).toMatch(/^[\x20-\x7e]*$/);
    }
    expect(decoded.replace(/\r\n/g, "")).not.toContain("\n");
    expect(readBuiltEmail(decoded).bodyHtml).toBe(htmlBody.replace(/\n/g, "\r\n"));
    expect(readBuiltEmail(decoded).bodyText).toContain("Grüße = 你好");
  });

  it.each([
    ["Jane Doe", "From: Jane Doe <sender@example.com>"],
    ['Doe, Jane "JD"', 'From: "Doe, Jane \\"JD\\"" <sender@example.com>'],
    ["Jürgen Müller", "From: =?UTF-8?B?"],
  ])("puts the display name %s in From", (fromName, header) => {
    const decoded = build({ fromName, requestReadReceipt: true });
    expect(decoded).toContain(header);
    expect(decoded).toContain("Disposition-Notification-To: sender@example.com");
    expect(readBuiltEmail(decoded)).toMatchObject({ fromName, fromAddress: "sender@example.com" });
  });

  it("folds long headers", () => {
    const to = Array.from({ length: 80 }, (_, i) => `recipient${i}@example.com`);
    const references = Array.from({ length: 60 }, (_, i) => `<message-${i}@example.com>`).join(" ");
    const decoded = build({ to, references });
    const head = decoded.slice(0, decoded.indexOf("\r\n\r\n"));

    for (const line of head.split("\r\n")) expect(line.length).toBeLessThanOrEqual(100);
    const unfolded = head.replace(/\r\n(?= )/g, "");
    expect(unfolded).toContain(`To: ${to.join(", ")}\r\n`);
    expect(unfolded).toContain(`References: ${references}\r\n`);
  });

  it("encodes a non-ASCII attachment name, with an ASCII fallback", () => {
    const decoded = build({
      attachments: [{ filename: "Übersicht (1).pdf", mimeType: "application/pdf", content: "A".repeat(400) }],
    });
    expect(decoded).toContain("filename*=UTF-8''%C3%9Cbersicht%20%281%29.pdf;");
    expect(decoded).toContain('filename="_bersicht (1).pdf"');
    expect(decoded).toMatch(/^[\x00-\x7f]*$/);
    for (const line of decoded.split("\r\n")) expect(line.length).toBeLessThanOrEqual(100);
  });

  it("includes Date and Message-ID headers", () => {
    const raw = buildRawEmail({
      from: "sender@example.com",
      to: ["to@example.com"],
      subject: "Test",
      htmlBody: "<p>Hi</p>",
    });

    const decoded = decodeBase64Url(raw);
    expect(decoded).toMatch(/Date: .+/);
    expect(decoded).toMatch(/Message-ID: <.+@example\.com>/);
  });

  it("RFC-encodes non-ASCII subjects so forwarding preserves every language", () => {
    const raw = buildRawEmail({
      from: "sender@example.com",
      to: ["to@example.com"],
      subject: "Fwd: Konto und Grüße — Привет 你好",
      htmlBody: "<p>Hallo</p>",
    });

    const decoded = decodeBase64Url(raw);
    const header = decoded.match(/^Subject: ([^\r\n]*(?:\r\n [^\r\n]*)*)/m)?.[1] ?? "";
    expect(header).toContain("=?UTF-8?B?");
    expect(header).not.toContain("Grüße");
    const restored = header
      .replace(/\r\n /g, " ")
      .split(" ")
      .map((word) => {
        const match = word.match(/^=\?UTF-8\?B\?(.+)\?=$/i);
        if (!match?.[1]) return word;
        const bytes = Uint8Array.from(atob(match[1]), (c) => c.charCodeAt(0));
        return new TextDecoder().decode(bytes);
      })
      .join("");
    expect(restored).toBe("Fwd: Konto und Grüße — Привет 你好");
  });

  it("includes CC and BCC headers", () => {
    const raw = buildRawEmail({
      from: "sender@example.com",
      to: ["to@example.com"],
      cc: ["cc@example.com"],
      bcc: ["bcc@example.com"],
      subject: "Test",
      htmlBody: "<p>Hi</p>",
    });

    const decoded = decodeBase64Url(raw);
    expect(decoded).toContain("Cc: cc@example.com");
    expect(decoded).toContain("Bcc: bcc@example.com");
  });

  it("includes In-Reply-To header", () => {
    const raw = buildRawEmail({
      from: "sender@example.com",
      to: ["to@example.com"],
      subject: "Re: Test",
      htmlBody: "<p>Reply</p>",
      inReplyTo: "<msg-id@gmail.com>",
      references: "<msg-id@gmail.com>",
    });

    const decoded = decodeBase64Url(raw);
    expect(decoded).toContain("In-Reply-To: <msg-id@gmail.com>");
    expect(decoded).toContain("References: <msg-id@gmail.com>");
  });

  it("generates plain text from HTML", () => {
    const raw = buildRawEmail({
      from: "sender@example.com",
      to: ["to@example.com"],
      subject: "Test",
      htmlBody: "<p>Hello</p><br><p>World</p>",
    });

    const decoded = decodeBase64Url(raw);
    expect(decoded).toContain("text/plain");
    expect(decoded).toContain("text/html");
  });

  it("handles multiple recipients", () => {
    const raw = buildRawEmail({
      from: "sender@example.com",
      to: ["a@example.com", "b@example.com"],
      subject: "Test",
      htmlBody: "<p>Hi</p>",
    });

    const decoded = decodeBase64Url(raw);
    expect(decoded).toContain("To: a@example.com, b@example.com");
  });

  it("builds email with attachments using multipart/mixed", () => {
    const raw = buildRawEmail({
      from: "sender@example.com",
      to: ["to@example.com"],
      subject: "With attachment",
      htmlBody: "<p>See attached</p>",
      attachments: [
        {
          filename: "test.txt",
          mimeType: "text/plain",
          content: btoa("Hello file content"),
        },
      ],
    });

    const decoded = decodeBase64Url(raw);
    expect(decoded).toContain("multipart/mixed");
    expect(decoded).toContain("multipart/alternative");
    expect(decoded).toContain('Content-Disposition: attachment; filename="test.txt"');
    expect(decoded).toContain("Content-Transfer-Encoding: base64");
    expect(decoded).toContain("<p>See attached</p>");
    expect(decoded).toContain("text/plain");
    expect(decoded).toContain("text/html");
  });

  it("builds email with multiple attachments", () => {
    const raw = buildRawEmail({
      from: "sender@example.com",
      to: ["to@example.com"],
      subject: "Multi attach",
      htmlBody: "<p>Files</p>",
      attachments: [
        { filename: "a.txt", mimeType: "text/plain", content: btoa("aaa") },
        { filename: "b.pdf", mimeType: "application/pdf", content: btoa("bbb") },
      ],
    });

    const decoded = decodeBase64Url(raw);
    expect(decoded).toContain('filename="a.txt"');
    expect(decoded).toContain('filename="b.pdf"');
    expect(decoded).toContain("application/pdf");
  });

  it("keeps multipart/alternative when no attachments", () => {
    const raw = buildRawEmail({
      from: "sender@example.com",
      to: ["to@example.com"],
      subject: "No attach",
      htmlBody: "<p>Plain</p>",
      attachments: [],
    });

    const decoded = decodeBase64Url(raw);
    expect(decoded).toContain("multipart/alternative");
    expect(decoded).not.toContain("multipart/mixed");
  });

  it("adds Disposition-Notification-To when a read receipt is requested", () => {
    const raw = buildRawEmail({
      from: "sender@example.com",
      to: ["to@example.com"],
      subject: "Test",
      htmlBody: "<p>Hi</p>",
      requestReadReceipt: true,
    });

    const decoded = decodeBase64Url(raw);
    expect(decoded).toContain("Disposition-Notification-To: sender@example.com");
  });

  it("omits Disposition-Notification-To by default", () => {
    const raw = buildRawEmail({
      from: "sender@example.com",
      to: ["to@example.com"],
      subject: "Test",
      htmlBody: "<p>Hi</p>",
    });

    const decoded = decodeBase64Url(raw);
    expect(decoded).not.toContain("Disposition-Notification-To");
  });
});

function decodeBase64Url(encoded: string): string {
  // Add back padding
  let base64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
  while (base64.length % 4 !== 0) {
    base64 += "=";
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}
