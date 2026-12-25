const isMac = navigator.userAgent.includes("Macintosh");

const MAC_SYMBOLS: Record<string, string> = {
  Ctrl: "⌘",
  Cmd: "⌘",
  CmdOrCtrl: "⌘",
  Alt: "⌥",
  Shift: "⇧",
};

/**
 * A key binding as its keyboard labels it. Bindings are stored as "Ctrl+K",
 * and ⌘ triggers those on a Mac, so that is what a Mac has to show.
 */
export function formatShortcut(binding: string, mac = isMac): string {
  if (!mac) return binding;
  return binding.replace(/(CmdOrCtrl|Ctrl|Cmd|Alt|Shift)\+/g, (_, key: string) => MAC_SYMBOLS[key]!);
}
