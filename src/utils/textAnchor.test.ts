import {
  applyTodoMarks,
  captureTextAnchor,
  clearTodoMarks,
  containsTextAnchor,
  parseTextAnchor,
} from "./textAnchor";

function body(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  return root;
}

/** Select from the nth occurrence of `text` inside a single text node. */
function select(root: HTMLElement, selector: string, from = 0, to?: number): Range {
  const node = root.querySelector(selector)!.firstChild as Text;
  const range = document.createRange();
  range.setStart(node, from);
  range.setEnd(node, to ?? node.length);
  return range;
}

const marked = (root: HTMLElement, id: string) =>
  [...root.querySelectorAll(`mark[data-sndmail-todo="${id}"]`)].map((m) => m.textContent).join("|");

describe("textAnchor", () => {
  it("finds the same words again after the markup around them changes", () => {
    const first = body("<p>Hi,</p><p id='x'>Call me on Tuesday at 5</p>");
    const anchor = captureTextAnchor(first, select(first, "#x"))!;
    const later = body("<div>Hi,\n  <span>Call me on <a>Tuesday</a>\n at 5</span></div>");
    expect(applyTodoMarks(later, [{ id: "t", anchor }])).toBe(1);
    expect(marked(later, "t").replace(/[\s|]+/g, "")).toBe("CallmeonTuesdayat5");
  });

  it("tells repeated text apart by what surrounds it", () => {
    const html = "<p id='a'>invoice one: pay</p><p id='b'>invoice two: pay</p>";
    const root = body(html);
    const anchor = captureTextAnchor(root, select(root, "#b", 13))!;
    expect(anchor.exact).toBe("pay");
    applyTodoMarks(root, [{ id: "t", anchor }]);
    expect(root.querySelector("#a mark")).toBeNull();
    expect(root.querySelector("#b mark")?.textContent).toBe("pay");
  });

  it("spans paragraphs, and leaves the markup untouched once cleared", () => {
    const html = "<p>one two</p><ul><li>three</li><li>four</li></ul>";
    const root = body(html);
    const range = document.createRange();
    range.setStart(root.querySelector("p")!.firstChild!, 4);
    range.setEnd(root.querySelectorAll("li")[1]!.firstChild!, 2);
    applyTodoMarks(root, [{ id: "t", anchor: captureTextAnchor(root, range)! }]);
    expect(marked(root, "t")).toBe("two|three|fo");
    clearTodoMarks(root);
    expect(root.innerHTML).toBe(html);
  });

  it("marks overlapping tasks, each in full", () => {
    const root = body("<p>send the signed contract today</p>");
    const outer = captureTextAnchor(root, select(root, "p"))!;
    const inner = captureTextAnchor(root, select(root, "p", 9, 24))!;
    expect(applyTodoMarks(root, [{ id: "o", anchor: outer }, { id: "i", anchor: inner }])).toBe(2);
    expect(root.querySelector('mark[data-sndmail-todo="i"]')?.textContent).toBe("signed contract");
    expect(root.textContent).toBe("send the signed contract today");
    // Running again must not stack marks on marks
    applyTodoMarks(root, [{ id: "o", anchor: outer }, { id: "i", anchor: inner }]);
    expect(root.querySelectorAll('mark[data-sndmail-todo="i"]')).toHaveLength(1);
  });

  it("reports text that is not there, and an empty selection", () => {
    const root = body("<p>hello</p>");
    const anchor = captureTextAnchor(root, select(root, "p"))!;
    expect(containsTextAnchor(body("<p>goodbye</p>"), anchor)).toBe(false);
    expect(captureTextAnchor(root, select(root, "p", 2, 2))).toBeNull();
  });

  it("does not trust what is in the database", () => {
    expect(parseTextAnchor(null)).toBeNull();
    expect(parseTextAnchor("{nope")).toBeNull();
    expect(parseTextAnchor('{"exact":""}')).toBeNull();
    expect(parseTextAnchor('{"exact":"a"}')).toMatchObject({ text: "a", prefix: "", suffix: "" });
  });
});
