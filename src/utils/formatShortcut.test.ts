import { formatShortcut, shortcutHint, withShortcut } from "./formatShortcut";

describe("formatShortcut", () => {
  it("shows Mac symbols on a Mac", () => {
    expect(formatShortcut("Ctrl+K", true)).toBe("⌘K");
    expect(formatShortcut("Cmd+Shift+E", true)).toBe("⌘⇧E");
    expect(formatShortcut("CmdOrCtrl+Alt+M", true)).toBe("⌘⌥M");
  });

  it("shows named keys as the keyboard prints them", () => {
    expect(formatShortcut("Backspace", true)).toBe("⌫");
    expect(formatShortcut("Control+Ctrl+A", true)).toBe("⌃⌘A");
    expect(formatShortcut("Ctrl+ArrowUp", false)).toBe("Ctrl+↑");
    expect(formatShortcut("F5", true)).toBe("F5");
  });

  it("hints the first key, or nothing", () => {
    expect(shortcutHint(["e", "y"])).toBe("e");
    expect(shortcutHint([])).toBe("");
    expect(withShortcut("Bold", ["Ctrl+B"])).toBe("Bold (Ctrl+B)");
    expect(withShortcut("Bold", undefined)).toBe("Bold");
  });

  it("leaves plain keys and sequences alone", () => {
    expect(formatShortcut("/", true)).toBe("/");
    expect(formatShortcut("g then i", true)).toBe("g then i");
  });

  it("leaves bindings as stored elsewhere", () => {
    expect(formatShortcut("Ctrl+K", false)).toBe("Ctrl+K");
  });
});
