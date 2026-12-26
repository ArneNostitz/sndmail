import { vi, type Mock } from "vitest";

vi.mock("@/services/db/settings", () => ({
  getSetting: vi.fn(async () => null),
  setSetting: vi.fn(async () => {}),
}));

import { getSetting, setSetting } from "@/services/db/settings";
import { getDefaultKeyMap } from "@/constants/shortcuts";
import { getPresetKeyMap } from "@/constants/shortcutPresets";
import { useShortcutStore } from "./shortcutStore";

const store = () => useShortcutStore.getState();
const keys = (id: string) => store().keyMap[id];

function stored(values: Record<string, string>) {
  (getSetting as Mock).mockImplementation(async (key: string) => values[key] ?? null);
}
function saved(key: string) {
  return (setSetting as Mock).mock.calls.filter((call) => call[0] === key).at(-1)?.[1];
}

describe("shortcutStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stored({});
    useShortcutStore.setState({ keyMap: getDefaultKeyMap(), presetId: "sndmail" });
  });

  it("gives an action several keys", () => {
    expect(store().addKey("action.archive", "Cmd+E")).toBeNull();
    expect(keys("action.archive")).toEqual(["e", "Ctrl+E"]);
    expect(JSON.parse(saved("custom_shortcuts"))).toEqual({ "action.archive": ["e", "Ctrl+E"] });
  });

  it("refuses a key another action has, however it is written", () => {
    expect(store().addKey("action.archive", "Cmd+k")).toBe("app.search");
    expect(keys("action.archive")).toEqual(["e"]);
    expect(setSetting).not.toHaveBeenCalled();
  });

  it("moves a taken key when asked to", () => {
    expect(store().addKey("action.archive", "s", { move: true })).toBeNull();
    expect(keys("action.archive")).toEqual(["e", "s"]);
    expect(keys("action.star")).toEqual([]);
  });

  it("adds a key only once", () => {
    store().addKey("action.archive", "e");
    expect(keys("action.archive")).toEqual(["e"]);
  });

  it("takes a preset key back on reset", () => {
    store().addKey("action.archive", "s", { move: true });
    store().resetKey("action.star");
    expect(keys("action.star")).toEqual(["s"]);
    expect(keys("action.archive")).toEqual(["e"]);
  });

  it("switches presets and remembers which", () => {
    store().addKey("action.archive", "y");
    store().applyPreset("gmail");
    expect(store().keyMap).toEqual(getPresetKeyMap("gmail"));
    expect(saved("shortcut_preset")).toBe("gmail");
    expect(saved("custom_shortcuts")).toBe("{}");
  });

  it("loads custom keys on top of the stored preset", async () => {
    stored({ shortcut_preset: "apple-mail", custom_shortcuts: '{"action.archive":["y"]}' });
    await store().loadKeyMap();
    expect(keys("action.archive")).toEqual(["y"]);
    expect(keys("action.compose")).toEqual(["Ctrl+N"]);
  });

  it("reads single keys from older settings and drops duplicates among them", async () => {
    stored({ custom_shortcuts: '{"action.star":"Cmd+K","action.archive":"Ctrl+K","action.delete":"x"}' });
    await store().loadKeyMap();
    const holders = Object.entries(store().keyMap).filter(([, list]) => list.some((key) => /\+K$/.test(key)));
    expect(holders).toHaveLength(1);
    expect(keys("app.search")).toEqual([]);
    expect(keys("action.delete")).toEqual(["x", "Backspace", "Delete"]);
  });
});
