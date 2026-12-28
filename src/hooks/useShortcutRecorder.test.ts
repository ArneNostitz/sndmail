import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { shortcutFromKeyboardEvent, useShortcutRecorder } from "./useShortcutRecorder";

describe("shortcutFromKeyboardEvent", () => {
  it("preserves the command and shift modifiers that were pressed", () => {
    expect(shortcutFromKeyboardEvent({
      key: "e",
      ctrlKey: false,
      metaKey: true,
      altKey: false,
      shiftKey: true,
    })).toBe("Ctrl+Shift+E");
  });

  it("waits for a non-modifier key", () => {
    expect(shortcutFromKeyboardEvent({
      key: "Meta",
      ctrlKey: false,
      metaKey: true,
      altKey: false,
      shiftKey: false,
    })).toBeNull();
  });
});

describe("useShortcutRecorder", () => {
  it("waits for a second key after a prefix", () => {
    const onRecord = vi.fn();
    const onPrefix = vi.fn();
    renderHook(() => useShortcutRecorder(true, onRecord, { prefixes: ["g"], onPrefix }));

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "g" }));
    expect(onPrefix).toHaveBeenCalledWith("g");
    expect(onRecord).not.toHaveBeenCalled();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "x" }));
    expect(onRecord).toHaveBeenCalledWith("g then x");
  });

  it("records combinations from the window without requiring button focus", () => {
    const onRecord = vi.fn();
    renderHook(() => useShortcutRecorder(true, onRecord));

    window.dispatchEvent(new KeyboardEvent("keydown", {
      key: "r",
      metaKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    }));

    expect(onRecord).toHaveBeenCalledWith("Ctrl+Shift+R");
  });

  it("uses the cross-platform command label required by Tauri global shortcuts", () => {
    const onRecord = vi.fn();
    renderHook(() => useShortcutRecorder(true, onRecord, { commandModifierLabel: "CmdOrCtrl" }));

    window.dispatchEvent(new KeyboardEvent("keydown", {
      key: "n",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    }));

    expect(onRecord).toHaveBeenCalledWith("CmdOrCtrl+N");
  });
});
