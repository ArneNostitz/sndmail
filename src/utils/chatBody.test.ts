import { chatBody, dropSignOff, findSignOff } from "./chatBody";
import { trimMessageBody } from "./messageTrim";

const cut = (text: string) => findSignOff(text.split("\n"));

describe("findSignOff", () => {
  it.each([
    "Works for me.\n\nBest regards,\nAnna Berg\nHead of Sales\n+43 1 234 567\nwww.example.com",
    "Passt!\n\nMit freundlichen Grüßen\nAnna Berg",
    "Passt!\n\nLiebe Grüße Anna",
    "Passt!\n\nLG",
    "See you.\n\nBest,\nAnna",
    "See you.\n\nKind regards\nAnna\nThis e-mail is confidential and intended only for the person it is addressed to. If you received it by mistake, delete it.",
  ])("cuts at the closing: %j", (text) => expect(cut(text)).toBe(2));

  it("keeps a thank you and drops the name under it", () => {
    expect(cut("Please send it.\nThanks,\nAnna")).toBe(2);
  });

  it.each([
    "Best regards",
    "Hi Sam\nThanks!\nSee you at 8",
    "Hotels:\nBest Western\nHilton",
    "Ok.\nBest regards,\nAnna\nPS: bring the keys",
    "Ok.\nBest regards,\nAnna\nCan you still call me tonight?",
    "Give Tom my\nbest regards from all of us",
    "Ok\nLG G4 for sale",
  ])("leaves the message alone: %j", (text) => expect(cut(text)).toBe(-1));
});

it("takes the sender's own name for a sign-off, and nobody else's", () => {
  const lines = ["The big room is yours.", "", "Anna", "+43 1 234 567"];
  expect(findSignOff(lines, "Anna Berg")).toBe(2);
  expect(findSignOff(lines, "Tom Reed")).toBe(-1);
});

describe("dropSignOff", () => {
  const run = (html: string) => dropSignOff(trimMessageBody(html, null));

  it("cuts an unmarked signature, pictures and all", () => {
    const result = run('<div>Works for me.<br><br><b>Best regards</b><br>Anna</div><p><img src="cid:logo"></p>');
    expect(result.html).toContain("Works for me.");
    expect(result.html).not.toMatch(/regards|Anna|img/);
    expect(result.trimmed).toBe(true);
  });

  it("drops a wrapped Outlook signature, but never the whole message", () => {
    expect(run('<div>Yes</div><div id="Signature">Anna</div>').html).not.toContain("Anna");
    expect(run('<div id="Signature">Yes, 10 is fine</div>').html).toContain("10 is fine");
  });

  it("cuts plain text", () => {
    expect(dropSignOff(trimMessageBody(null, "Yes.\n\nLG\nAnna")).text).toBe("Yes.");
  });
});

describe("chatBody", () => {
  it("strips empty space at both ends", () => {
    expect(chatBody("<div><br></div><div>Hi<br><br></div><p>&nbsp;</p>")).toEqual({ html: "<div>Hi</div>", designed: false });
  });

  it("drops tracking pixels and turns emoji pictures into text", () => {
    const { html, designed } = chatBody('<div>Hi <img data-emoji="🎉" src="https://x.example/e.png"></div><img src="https://x.example/o.gif" width="1" height="1">');
    expect(designed).toBe(false);
    expect(html).toBe("<div>Hi 🎉</div>");
  });

  it.each([
    "<table><tr><td>1</td></tr></table>",
    '<p>Look</p><img src="https://x.example/a.png">',
    '<div style="background-color:#ffcc00">Sale</div>',
  ])("leaves designed mail its layout: %s", (html) => expect(chatBody(html)).toEqual({ html, designed: true }));

  it("does not take a white wrapper or a pasted picture for a design", () => {
    expect(chatBody('<div style="background-color: rgb(255, 255, 255)">Hi</div>').designed).toBe(false);
    expect(chatBody('<div>Hi <img src="cid:1"></div>').designed).toBe(false);
  });
});
