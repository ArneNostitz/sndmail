const isMac = navigator.userAgent.includes("Macintosh");

const MAC_SYMBOLS: Record<string, string> = {
  Control: "⌃",
  Ctrl: "⌘",
  Cmd: "⌘",
  CmdOrCtrl: "⌘",
  Alt: "⌥",
  Shift: "⇧",
};

const KEY_LABELS: Record<string, string> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Escape: "Esc",
};

const MAC_KEY_LABELS: Record<string, string> = {
  Backspace: "⌫",
  Delete: "⌦",
  Enter: "↩",
};

/**
 * A key binding as its keyboard labels it. Bindings are stored as "Ctrl+K",
 * and ⌘ triggers those on a Mac, so that is what a Mac has to show.
 */
export function formatShortcut(binding: string, mac = isMac): string {
  const labels = mac ? { ...KEY_LABELS, ...MAC_KEY_LABELS } : KEY_LABELS;
  const named = binding.replace(/[A-Z][a-z]\w+$/, (key) => labels[key] ?? key);
  if (!mac) return named;
  return named.replace(/(CmdOrCtrl|Control|Ctrl|Cmd|Alt|Shift)\+(?=.)/g, (_, key: string) => MAC_SYMBOLS[key]!);
}

/** The key to show for an action, or "" when it has none. */
export function shortcutHint(bindings: readonly string[] | undefined): string {
  return bindings?.[0] ? formatShortcut(bindings[0]) : "";
}

/** "Bold (⌘B)", or just "Bold" when the action has no key. */
export function withShortcut(label: string, bindings: readonly string[] | undefined): string {
  const hint = shortcutHint(bindings);
  return hint ? `${label} (${hint})` : label;
}
