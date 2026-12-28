import { Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { splitAtQuote } from "./splitAtQuote";

const quoted = (own: string) =>
  `${own}<br><br><div style="border-left:2px solid #ccc">On Dec 3, 2026, Ada wrote:<br><p>Can we meet?</p></div>`;

describe("splitAtQuote", () => {
  it("keeps the quoted mail out of what the user wrote, as the editor holds it", () => {
    const editor = new Editor({ extensions: [StarterKit], content: quoted("<p>Sure, Friday</p>") });
    const { own, quote } = splitAtQuote(editor.getHTML());
    editor.destroy();
    expect(own).toContain("Sure, Friday");
    expect(own).not.toContain("Ada");
    expect(quote).toContain("Ada wrote:");
    expect(quote).toContain("Can we meet?");
  });

  it("treats text without a quote as the user's own", () => {
    expect(splitAtQuote("<p>On Friday I wrote a letter</p>")).toEqual({
      own: "<p>On Friday I wrote a letter</p>",
      quote: "",
    });
  });
});
