import { create } from "zustand";
import { getDefaultKeyMap, type KeyMap } from "@/constants/shortcuts";
import { getPresetKeyMap, isShortcutPresetId, type ShortcutPresetId } from "@/constants/shortcutPresets";
import { getSetting, setSetting } from "@/services/db/settings";
import { canonicalKey, keysConflict } from "@/utils/shortcutKeys";
import { reportError } from "./toastStore";

interface ShortcutState {
  /** Every action's key bindings, the one to show first. No key is on two actions. */
  keyMap: KeyMap;
  /** The preset the bindings start from. */
  presetId: ShortcutPresetId;
  /** Load the preset and custom bindings from DB */
  loadKeyMap: () => Promise<void>;
  /**
   * Give an action one more key. A key another action holds is refused and that
   * action's id returned; `move` takes the key away from it instead.
   */
  addKey: (id: string, key: string, options?: { move?: boolean }) => string | null;
  /** Take one key away from an action */
  removeKey: (id: string, key: string) => void;
  /** Give an action back its preset keys, taking them from any action using them now */
  resetKey: (id: string) => void;
  /** Reset all shortcuts to the preset */
  resetAll: () => void;
  /** Switch every shortcut to a preset, dropping custom bindings */
  applyPreset: (id: ShortcutPresetId) => void;
}

const SETTINGS_KEY = "custom_shortcuts";
const PRESET_KEY = "shortcut_preset";

export function sameKeys(a: readonly string[] = [], b: readonly string[] = []): boolean {
  return a.length === b.length && a.every((key, i) => canonicalKey(key) === canonicalKey(b[i]!));
}

/** The other action that already uses a key, if any. */
export function findShortcutOwner(keyMap: KeyMap, id: string, key: string): string | null {
  for (const [otherId, keys] of Object.entries(keyMap)) {
    if (otherId !== id && keys.some((other) => keysConflict(other, key))) return otherId;
  }
  return null;
}

/** Leave `id` with these keys, and nobody else with any of them. */
function assignKeys(keyMap: KeyMap, id: string, keys: string[]): KeyMap {
  const next: KeyMap = {};
  for (const [otherId, others] of Object.entries(keyMap)) {
    next[otherId] = otherId === id
      ? keys
      : others.filter((other) => !keys.some((key) => keysConflict(other, key)));
  }
  return next;
}

/**
 * Stored bindings on top of the preset. Settings written before duplicates were
 * refused can hold one key twice, and a new default can land on a key chosen
 * earlier: the stored choice wins, then whichever action comes first.
 */
function mergeStored(presetId: ShortcutPresetId, stored: Record<string, unknown>): KeyMap {
  const preset = getPresetKeyMap(presetId);
  const custom: KeyMap = {};
  for (const id of Object.keys(preset)) {
    const value = stored[id];
    if (Array.isArray(value)) {
      custom[id] = value.filter((key): key is string => typeof key === "string" && key !== "");
    } else if (typeof value === "string") {
      // Written when an action had one key. ⌫ and ⌦ deleted whatever that was.
      custom[id] = [value, ...(id === "action.delete" ? ["Backspace", "Delete"] : [])].filter(Boolean);
    }
  }

  const merged = { ...preset, ...custom };
  const taken: string[] = [];
  const ids = [...Object.keys(custom), ...Object.keys(preset).filter((id) => !(id in custom))];
  for (const id of ids) {
    merged[id] = merged[id]!.filter((key) => {
      if (taken.some((other) => keysConflict(other, key))) return false;
      taken.push(key);
      return true;
    });
  }
  return merged;
}

function persist(presetId: ShortcutPresetId, keyMap: KeyMap) {
  const preset = getPresetKeyMap(presetId);
  // Only persist what differs from the preset
  const overrides = Object.fromEntries(
    Object.entries(keyMap).filter(([id, keys]) => !sameKeys(preset[id], keys)),
  );
  Promise.all([
    setSetting(PRESET_KEY, presetId),
    setSetting(SETTINGS_KEY, JSON.stringify(overrides)),
  ]).catch((err) => reportError("Couldn't save your keyboard shortcuts", err));
}

export const useShortcutStore = create<ShortcutState>((set, get) => {
  const update = (keyMap: KeyMap, presetId = get().presetId) => {
    set({ keyMap, presetId });
    persist(presetId, keyMap);
  };

  return {
    keyMap: getDefaultKeyMap(),
    presetId: "sndmail",

    loadKeyMap: async () => {
      try {
        const [storedPreset, raw] = await Promise.all([getSetting(PRESET_KEY), getSetting(SETTINGS_KEY)]);
        const presetId = isShortcutPresetId(storedPreset) ? storedPreset : "sndmail";
        set({ presetId, keyMap: getPresetKeyMap(presetId) });
        if (raw) set({ keyMap: mergeStored(presetId, JSON.parse(raw) as Record<string, unknown>) });
      } catch (err) {
        reportError("Couldn't load your keyboard shortcuts", err);
      }
    },

    addKey: (id, rawKey, { move = false } = {}) => {
      const key = canonicalKey(rawKey);
      const { keyMap } = get();
      const own = keyMap[id] ?? [];
      if (own.some((other) => canonicalKey(other) === key)) return null;
      const owner = findShortcutOwner(keyMap, id, key);
      if (owner && !move) return owner;
      update(assignKeys(keyMap, id, [...own, key]));
      return null;
    },

    removeKey: (id, key) => {
      const { keyMap } = get();
      update({ ...keyMap, [id]: (keyMap[id] ?? []).filter((other) => other !== key) });
    },

    resetKey: (id) => {
      const { keyMap, presetId } = get();
      update(assignKeys(keyMap, id, getPresetKeyMap(presetId)[id] ?? []));
    },

    resetAll: () => update(getPresetKeyMap(get().presetId)),

    applyPreset: (id) => update(getPresetKeyMap(id), id),
  };
});
