import { getDefaultKeyMap, type KeyMap } from "./shortcuts";

export type ShortcutPresetId = "sndmail" | "gmail" | "apple-mail";

interface ShortcutPreset {
  id: ShortcutPresetId;
  label: string;
  /**
   * What differs from sndmail's own keys. An action the other app has no key
   * for keeps sndmail's, unless that key means something else over there.
   */
  overrides: KeyMap;
}

export const SHORTCUT_PRESETS: ShortcutPreset[] = [
  { id: "sndmail", label: "sndMail", overrides: {} },
  {
    // https://support.google.com/mail/answer/6594
    id: "gmail",
    label: "Gmail",
    overrides: {
      "nav.open": ["o", "Enter"],
      "nav.escape": ["Escape", "u"],
      "action.selectAll": ["* then a", "Ctrl+A"],
      "action.createTaskFromEmail": ["Shift+T"],
      "app.search": ["/", "Ctrl+K"],
      // "u" goes back to the list and "p" is the previous message in Gmail, so
      // neither may unsubscribe or pin.
      "action.unsubscribe": ["Ctrl+Shift+U"],
      "action.pin": ["Shift+P"],
      "action.undo": ["z", "Ctrl+Z"],
      "action.summarizeThread": ["Shift+Z"],
    },
  },
  {
    // https://support.apple.com/guide/mail/mlhlb94f262b/mac and Mail's menus
    id: "apple-mail",
    label: "Apple Mail",
    overrides: {
      "nav.open": ["Ctrl+O"],
      "nav.goInbox": ["Ctrl+1", "g then i"],
      "action.compose": ["Ctrl+N"],
      "action.reply": ["Ctrl+R"],
      "action.replyAll": ["Ctrl+Shift+R"],
      "action.forward": ["Ctrl+Shift+F"],
      "action.archive": ["Control+Ctrl+A"],
      "action.delete": ["Backspace", "Delete"],
      "action.spam": ["Ctrl+Shift+J"],
      "action.star": ["Ctrl+Shift+L"],
      "action.moveToFolder": ["Control+Ctrl+M"],
      "app.search": ["Ctrl+Alt+F", "Ctrl+K"],
      "app.send": ["Ctrl+Shift+D"],
      "app.syncFolder": ["Ctrl+Shift+N"],
      "app.toggleSidebar": ["Control+Ctrl+S"],
    },
  },
];

export function isShortcutPresetId(value: string | null): value is ShortcutPresetId {
  return SHORTCUT_PRESETS.some((preset) => preset.id === value);
}

/** Every action's keys under a preset. */
export function getPresetKeyMap(id: ShortcutPresetId): KeyMap {
  return { ...getDefaultKeyMap(), ...SHORTCUT_PRESETS.find((preset) => preset.id === id)?.overrides };
}
