import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/services/db/settings", () => ({
  getSetting: vi.fn(async () => null),
  setSetting: vi.fn(async () => {}),
}));
vi.mock("@/services/globalShortcut", () => ({
  DEFAULT_SHORTCUT: "CmdOrCtrl+Shift+M",
  getCurrentShortcut: vi.fn(() => "CmdOrCtrl+Shift+M"),
  registerComposeShortcut: vi.fn(async () => {}),
}));

import { useShortcutStore } from "@/stores/shortcutStore";
import { getDefaultKeyMap } from "@/constants/shortcuts";
import { registerComposeShortcut } from "@/services/globalShortcut";
import { ShortcutsTab } from "./ShortcutsTab";

describe("ShortcutsTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useShortcutStore.setState({ keyMap: getDefaultKeyMap(), presetId: "sndmail" });
  });

  it("shows the global compose shortcut and the bindings", () => {
    render(<ShortcutsTab />);

    expect(screen.getByText("Quick compose")).toBeInTheDocument();
    expect(screen.getByText("CmdOrCtrl+Shift+M")).toBeInTheDocument();
    expect(screen.getByText("Navigation")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reset all" })).not.toBeInTheDocument();
  });

  it("offers a reset once a binding differs from its default", () => {
    useShortcutStore.setState({ keyMap: { ...getDefaultKeyMap(), "nav.next": ["Ctrl+J"] } });
    render(<ShortcutsTab />);

    fireEvent.click(screen.getByRole("button", { name: "Reset all" }));

    expect(useShortcutStore.getState().keyMap["nav.next"]).toEqual(["j"]);
  });

  const add = (name: string, init: KeyboardEventInit) => {
    fireEvent.click(screen.getByRole("button", { name: `Add a shortcut for ${name}` }));
    fireEvent.keyDown(window, init);
  };

  it("adds a second shortcut and removes one", () => {
    render(<ShortcutsTab />);
    add("Archive", { key: "y" });
    expect(useShortcutStore.getState().keyMap["action.archive"]).toEqual(["e", "y"]);

    fireEvent.click(screen.getByRole("button", { name: "Remove e from Archive" }));
    expect(useShortcutStore.getState().keyMap["action.archive"]).toEqual(["y"]);
  });

  it("refuses a taken shortcut, naming its action, and can move it", () => {
    render(<ShortcutsTab />);
    add("Archive", { key: "s" });
    expect(screen.getByRole("alert")).toHaveTextContent("s is already used by “Star / Unstar”");
    expect(useShortcutStore.getState().keyMap["action.archive"]).toEqual(["e"]);

    fireEvent.click(screen.getByRole("button", { name: "Use it here instead" }));
    expect(useShortcutStore.getState().keyMap["action.archive"]).toEqual(["e", "s"]);
    expect(useShortcutStore.getState().keyMap["action.star"]).toEqual([]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the system-wide shortcut and the in-app ones apart", () => {
    render(<ShortcutsTab />);
    add("Archive", { key: "m", metaKey: true, shiftKey: true });
    expect(screen.getByRole("alert")).toHaveTextContent("Quick compose");

    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(screen.getByRole("alert")).toHaveTextContent("Search mail");
    expect(registerComposeShortcut).not.toHaveBeenCalled();
  });

  it("switches presets, asking first when there are custom shortcuts", () => {
    render(<ShortcutsTab />);
    fireEvent.click(screen.getByRole("radio", { name: "Gmail" }));
    expect(useShortcutStore.getState().keyMap["app.search"]).toEqual(["/", "Ctrl+K"]);

    add("Archive", { key: "y" });
    fireEvent.click(screen.getByRole("radio", { name: "Apple Mail" }));
    expect(useShortcutStore.getState().presetId).toBe("gmail");
    fireEvent.click(screen.getByRole("button", { name: "Switch preset" }));
    expect(useShortcutStore.getState().presetId).toBe("apple-mail");
    expect(useShortcutStore.getState().keyMap["action.compose"]).toEqual(["Ctrl+N"]);
  });
});
