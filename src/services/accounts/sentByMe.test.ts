import { describe, it, expect } from "vitest";
import { classifyGmailMessage, classifyImapMessage, isSentByMe } from "./sentByMe";

const own = new Set(["me@noria.test", "me@matchmii.test"]);

const verdict = (labelIds: string[], from: string, to: string | null, cc: string | null = null, bcc: string | null = null) =>
  classifyGmailMessage({ labelIds, fromAddress: from, toAddresses: to, ccAddresses: cc, bccAddresses: bcc }, own).sentByMe;

describe("isSentByMe", () => {
  it("lets the recorded verdict win over the From address", () => {
    expect(isSentByMe({ from_address: "me@matchmii.test", sent_by_me: 0 }, own)).toBe(false);
    expect(isSentByMe({ from_address: "unlisted@matchmii.test", sent_by_me: 1 }, own)).toBe(true);
  });

  it("falls back to the address while there is no verdict", () => {
    expect(isSentByMe({ from_address: "Me@Matchmii.test", sent_by_me: null }, own)).toBe(true);
    expect(isSentByMe({ from_address: "friend@x.test" }, own)).toBe(false);
    expect(isSentByMe({ from_address: null }, own)).toBe(false);
  });
});

// The same cases as the Rust tests in src-tauri/src/worker/mail/sent.rs
describe("classifyGmailMessage", () => {
  it("goes by the Sent folder, not the From header", () => {
    expect(verdict(["SENT"], "me@matchmii.test", "Customer <c@x.test>")).toBe(true);
    expect(verdict(["INBOX"], "me@matchmii.test", "Customer <c@x.test>")).toBe(false);
    expect(verdict(["SENT"], "other@matchmii.test", "c@x.test")).toBe(true);
    expect(verdict(["SENT", "INBOX"], "Me@Noria.test", "c@x.test", "me@noria.test")).toBe(true);
  });

  it("treats mail an app relayed back to the user as received", () => {
    expect(verdict(["SENT", "INBOX"], "me@noria.test", '"Me, Myself" <me@noria.test>')).toBe(false);
    expect(verdict(["SENT", "INBOX"], "hello@matchmii.test", "me@noria.test")).toBe(false);
    expect(verdict(["SENT", "INBOX"], "hello@matchmii.test", "undisclosed-recipients:;")).toBe(false);
    // Archiving it must not turn it into sent mail
    expect(verdict(["SENT"], "me@noria.test", "me@noria.test")).toBe(false);
  });

  it("counts a Bcc-only mail as sent", () => {
    expect(verdict(["SENT"], "me@noria.test", "undisclosed-recipients:;")).toBe(true);
    expect(verdict(["SENT"], "me@noria.test", null, null, "c@x.test")).toBe(true);
  });

  it("leaves drafts undecided", () => {
    expect(verdict(["DRAFT"], "me@noria.test", "c@x.test")).toBeNull();
  });
});

describe("classifyImapMessage", () => {
  it("trusts Sent and Inbox and leaves the rest to the address", () => {
    expect(classifyImapMessage(["SENT"]).sentByMe).toBe(true);
    expect(classifyImapMessage(["INBOX"]).sentByMe).toBe(false);
    expect(classifyImapMessage(["archive"]).sentByMe).toBeNull();
    expect(classifyImapMessage(["DRAFT"]).sentByMe).toBeNull();
  });
});
