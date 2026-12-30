import { bindingFromEvent, canonicalKey, keysConflict, matchesKey } from "./shortcutKeys";

const press = (key: string, init: Partial<KeyboardEvent> = {}) =>
  ({ key, code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init });

describe("canonicalKey", () => {
  it.each([
    ["Cmd+K", "Ctrl+K"],
    ["CmdOrCtrl+Shift+m", "Ctrl+Shift+M"],
    ["Shift+Ctrl+E", "Ctrl+Shift+E"],
    ["J", "j"],
    ["Shift+#", "#"],
    ["Ctrl+Up", "Ctrl+ArrowUp"],
    ["Ctrl++", "Ctrl++"],
    ["+", "+"],
    ["g then I", "g then i"],
  ])("reads %s as %s", (binding, canonical) => {
    expect(canonicalKey(binding)).toBe(canonical);
  });
});

describe("bindingFromEvent", () => {
  it("waits for a key while only modifiers are down", () => {
    expect(bindingFromEvent(press("Meta", { metaKey: true }))).toBeNull();
  });

  it("tells Control+Command from Command", () => {
    expect(bindingFromEvent(press("a", { metaKey: true }))).toBe("Ctrl+A");
    expect(bindingFromEvent(press("a", { metaKey: true, ctrlKey: true }))).toBe("Control+Ctrl+A");
  });

  it("reads the letter Option hides on a Mac", () => {
    expect(bindingFromEvent(press("ƒ", { metaKey: true, altKey: true, code: "KeyF" }))).toBe("Ctrl+Alt+F");
    expect(bindingFromEvent(press("Dead", { altKey: true, code: "KeyU" }))).toBe("Alt+U");
  });
});

describe("matchesKey", () => {
  it("accepts any of an action's keys", () => {
    expect(matchesKey(["/", "Cmd+K"], press("k", { metaKey: true }))).toBe(true);
    expect(matchesKey(["/", "Cmd+K"], press("k"))).toBe(false);
    expect(matchesKey(undefined, press("k"))).toBe(false);
  });
});

describe("keysConflict", () => {
  it("finds the same press however it is written", () => {
    expect(keysConflict("Cmd+Shift+P", "Ctrl+Shift+p")).toBe(true);
    expect(keysConflict("j", "Shift+J")).toBe(false);
  });

  it("finds a key that starts a two-key shortcut", () => {
    expect(keysConflict("g", "g then i")).toBe(true);
    expect(keysConflict("g then i", "g then s")).toBe(false);
    expect(keysConflict("i", "g then i")).toBe(false);
  });
});
