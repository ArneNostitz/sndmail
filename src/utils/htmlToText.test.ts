import { htmlToText, messageText } from "./htmlToText";

describe("htmlToText", () => {
  it("drops scripts and styles and decodes entities", () => {
    expect(
      htmlToText("<style>.a{color:red}</style><script>track()</script><p>Caf&eacute; &amp; bar</p>"),
    ).toBe("Café & bar");
  });

  it("keeps words in neighbouring blocks and cells apart", () => {
    expect(htmlToText("<div>Invoice</div><div>Total</div><table><tr><td>Tax</td><td>19%</td></tr></table>")).toBe(
      "Invoice\nTotal\nTax 19%",
    );
  });

  it("removes the invisible padding newsletters put in their preview", () => {
    expect(htmlToText("<p>Sale&zwnj;&nbsp;&zwnj;&nbsp;now</p>")).toBe("Sale now");
  });
});

describe("messageText", () => {
  const message = { body_text: null, body_html: null, snippet: "short" };

  it("prefers the text part, then the HTML, then the snippet", () => {
    expect(messageText({ ...message, body_text: "plain", body_html: "<p>html</p>" })).toBe("plain");
    expect(messageText({ ...message, body_text: "", body_html: "<p>html</p>" })).toBe("html");
    expect(messageText(message)).toBe("short");
  });
});
