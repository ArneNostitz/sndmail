import { keysConflict } from "@/utils/shortcutKeys";
import { getDefaultKeyMap } from "./shortcuts";
import { SHORTCUT_PRESETS, getPresetKeyMap } from "./shortcutPresets";

describe.each(SHORTCUT_PRESETS)("$label preset", ({ id, overrides }) => {
  it("never puts one key on two actions", () => {
    const keys = Object.entries(getPresetKeyMap(id)).flatMap(([action, list]) => list.map((key) => ({ action, key })));
    const clashes = keys.flatMap((a, i) =>
      keys.slice(i + 1).filter((b) => keysConflict(a.key, b.key)).map((b) => `${a.key}: ${a.action} / ${b.action}`));
    expect(clashes).toEqual([]);
  });

  it("leaves Quick compose's system-wide default alone", () => {
    expect(Object.values(getPresetKeyMap(id)).flat().some((key) => keysConflict(key, "CmdOrCtrl+Shift+M"))).toBe(false);
  });

  it("only names actions that exist", () => {
    const known = getDefaultKeyMap();
    expect(Object.keys(overrides).filter((action) => !known[action])).toEqual([]);
  });
});
