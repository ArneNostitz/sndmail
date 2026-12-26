import { useEffect, useRef } from "react";
import { bindingFromEvent } from "@/utils/shortcutKeys";

type CommandModifierLabel = "Ctrl" | "CmdOrCtrl";

export function shortcutFromKeyboardEvent(
  event: Parameters<typeof bindingFromEvent>[0],
  commandModifierLabel: CommandModifierLabel = "Ctrl",
): string | null {
  return bindingFromEvent(event)?.replace(/\bCtrl\+/, `${commandModifierLabel}+`) ?? null;
}

interface ShortcutRecorderOptions {
  commandModifierLabel?: CommandModifierLabel;
  /** Keys that wait for a second one, recorded as "g then i". */
  prefixes?: readonly string[];
  /** A prefix was pressed, and the second key is awaited. */
  onPrefix?: (prefix: string) => void;
}

/**
 * Capture a shortcut at the window boundary so recording does not depend on
 * WebKit focusing a button after it is clicked.
 */
export function useShortcutRecorder(
  active: boolean,
  onRecord: (shortcut: string) => void,
  { commandModifierLabel = "Ctrl", prefixes, onPrefix }: ShortcutRecorderOptions = {},
): void {
  const latest = useRef({ onRecord, onPrefix, prefixes });
  useEffect(() => {
    latest.current = { onRecord, onPrefix, prefixes };
  });

  useEffect(() => {
    if (!active) return;
    let prefix: string | null = null;

    const handleKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();

      const shortcut = shortcutFromKeyboardEvent(event, commandModifierLabel);
      if (!shortcut) return;
      if (!prefix && latest.current.prefixes?.includes(shortcut)) {
        prefix = shortcut;
        latest.current.onPrefix?.(shortcut);
        return;
      }
      const recorded = prefix ? `${prefix} then ${shortcut}` : shortcut;
      prefix = null;
      latest.current.onRecord(recorded);
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [active, commandModifierLabel]);
}
