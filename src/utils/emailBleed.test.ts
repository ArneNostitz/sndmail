import { fitEmailPadding } from "./emailBleed";

/** jsdom has no layout: every element is given a box from its data-box. */
function load(html: string): Document {
  const doc = document;
  doc.body.innerHTML = html;
  doc.body.style.cssText = "";
  const rect = (el: Element, left: number, width: number, height: number) => {
    el.getBoundingClientRect = () => ({ left, right: left + width, width, height }) as DOMRect;
  };
  rect(doc.body, 0, 800, 400);
  for (const el of doc.body.querySelectorAll<HTMLElement>("[data-box]")) {
    const [left, width, height] = el.dataset.box!.split(",").map(Number);
    rect(el, left!, width!, height!);
  }
  return doc;
}

describe("fitEmailPadding", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    document.body.style.cssText = "";
  });

  it("drops the padding when a full-width backdrop holds the mail", () => {
    const doc = load('<div data-box="0,800,400" style="background-color:#f0f0f0">x</div>');
    fitEmailPadding(doc);
    expect(doc.body.style.padding).toBe("0px");
  });

  it("finds stacked backdrops inside a plain wrapper", () => {
    const doc = load(
      '<div data-box="0,800,400"><div data-box="0,800,150" style="background-color:#ddeeff"></div><div data-box="0,800,150" style="background-color:#222222"></div></div>',
    );
    fitEmailPadding(doc);
    expect(doc.body.style.padding).toBe("0px");
  });

  it.each([
    ["a white wrapper", '<div data-box="0,800,400" style="background-color:#ffffff">x</div>'],
    ["a small coloured bar", '<div data-box="0,800,40" style="background-color:#eeeeee">x</div>'],
    ["a narrow coloured card", '<div data-box="100,600,400" style="background-color:#eeeeee">x</div>'],
  ])("keeps the padding for %s", (_name, html) => {
    const doc = load(html);
    fitEmailPadding(doc);
    expect(doc.body.style.padding).toBe("");
  });
});
