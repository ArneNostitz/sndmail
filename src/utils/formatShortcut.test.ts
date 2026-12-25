import { formatShortcut } from "./formatShortcut";

describe("formatShortcut", () => {
  it("shows Mac symbols on a Mac", () => {
    expect(formatShortcut("Ctrl+K", true)).toBe("⌘K");
    expect(formatShortcut("Cmd+Shift+E", true)).toBe("⌘⇧E");
    expect(formatShortcut("CmdOrCtrl+Alt+M", true)).toBe("⌘⌥M");
  });

  it("leaves plain keys and sequences alone", () => {
    expect(formatShortcut("/", true)).toBe("/");
    expect(formatShortcut("g then i", true)).toBe("g then i");
  });

  it("leaves bindings as stored elsewhere", () => {
    expect(formatShortcut("Ctrl+K", false)).toBe("Ctrl+K");
  });
});
