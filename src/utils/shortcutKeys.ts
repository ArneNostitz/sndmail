/**
 * Key bindings as text: "j", "#", "Ctrl+Shift+E", "g then i".
 *
 * One press can be written several ways ("Cmd+K", "Ctrl+k", "CmdOrCtrl+K"),
 * so everything that compares bindings goes through `canonicalKey` first.
 * Two bindings are the same shortcut exactly when their canonical forms match.
 */

type KeyEvent = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"> & {
  code?: string;
};

const MODIFIER = /^(CmdOrCtrl|Control|Ctrl|Cmd|Alt|Shift)\+(?=.)/;
const MODIFIER_KEYS = new Set(["Control", "Meta", "Shift", "Alt", "AltGraph", "CapsLock", "Fn"]);
const KEY_ALIASES: Record<string, string> = {
  Up: "ArrowUp",
  Down: "ArrowDown",
  Left: "ArrowLeft",
  Right: "ArrowRight",
  Esc: "Escape",
  " ": "Space",
};

function isLetter(key: string): boolean {
  return key.length === 1 && key.toLowerCase() !== key.toUpperCase();
}

function canonicalPress(press: string): string {
  const mods = new Set<string>();
  let rest = press;
  for (let match = MODIFIER.exec(rest); match; match = MODIFIER.exec(rest)) {
    const name = match[1]!;
    mods.add(name === "Cmd" || name === "CmdOrCtrl" ? "Ctrl" : name);
    rest = rest.slice(match[0].length);
  }
  let key = KEY_ALIASES[rest] ?? rest;

  // Typing "#" takes Shift on one keyboard and not on another. The character
  // already says which key was meant.
  if (key.length === 1 && !isLetter(key) && !mods.has("Ctrl")) mods.delete("Shift");
  if (isLetter(key)) key = mods.size > 0 ? key.toUpperCase() : key.toLowerCase();

  const ordered = ["Control", "Ctrl", "Alt", "Shift"].filter((mod) => mods.has(mod));
  return [...ordered, key].join("+");
}

/** The one spelling of a binding that everything is compared by. */
export function canonicalKey(binding: string): string {
  return binding.split(" then ").map((press) => canonicalPress(press.trim() || press)).join(" then ");
}

/** The canonical binding for a key press, or null while only modifiers are down. */
export function bindingFromEvent(e: KeyEvent): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;

  let key = e.key;
  // ⌥ turns a letter into another character on a Mac ("å", or a dead key), and
  // Control can turn it into a control character. The physical key still knows.
  const physical = /^(?:Key([A-Z])|Digit(\d))$/.exec(e.code ?? "");
  if (physical && (e.altKey || e.ctrlKey) && !/^[!-~]$/.test(key)) {
    key = physical[1] ?? physical[2]!;
  }
  if (key === "Dead" || key === "Process" || key === "Unidentified") return null;

  const mods = [
    // ⌘ and Ctrl both mean "Ctrl" in a binding; held together they are the
    // Mac's ⌃⌘ shortcuts.
    e.ctrlKey && e.metaKey ? "Control+" : "",
    e.ctrlKey || e.metaKey ? "Ctrl+" : "",
    e.altKey ? "Alt+" : "",
    e.shiftKey ? "Shift+" : "",
  ].join("");
  return canonicalPress(mods + key);
}

/** Whether a key press is one of these bindings. */
export function matchesKey(bindings: string | readonly string[] | undefined, e: KeyEvent): boolean {
  if (!bindings) return false;
  const pressed = bindingFromEvent(e);
  if (!pressed) return false;
  const list = typeof bindings === "string" ? [bindings] : bindings;
  return list.some((binding) => canonicalKey(binding) === pressed);
}

/**
 * Whether two bindings cannot both work: the same press, or a single key that
 * is also the first half of a two-key shortcut ("g" and "g then i").
 */
export function keysConflict(a: string, b: string): boolean {
  const left = canonicalKey(a);
  const right = canonicalKey(b);
  return left === right || left.startsWith(`${right} then `) || right.startsWith(`${left} then `);
}
