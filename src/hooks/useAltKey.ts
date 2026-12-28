import { useSyncExternalStore } from "react";

let held = false;
const listeners = new Set<() => void>();

function set(next: boolean) {
  if (next === held) return;
  held = next;
  for (const listener of listeners) listener();
}

const fromEvent = (e: Event) => set((e as KeyboardEvent | MouseEvent).altKey);
const release = () => set(false);

/**
 * Follow ⌥ on a window, or on the document of an email frame, whose keys never
 * reach the window. Pointer moves count too: ⌥ can go down or up while another
 * app has the keyboard.
 */
export function watchAltKey(target: Window | Document): () => void {
  const events = ["keydown", "keyup", "mousemove"];
  for (const event of events) target.addEventListener(event, fromEvent, true);
  target.addEventListener("blur", release);
  return () => {
    for (const event of events) target.removeEventListener(event, fromEvent, true);
    target.removeEventListener("blur", release);
  };
}

let unwatch: (() => void) | null = null;

function subscribe(listener: () => void) {
  if (listeners.size === 0) unwatch = watchAltKey(window);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    unwatch?.();
    held = false;
  };
}

/** Whether ⌥ is held down, for a button that does something else with it. */
export function useAltKey(): boolean {
  return useSyncExternalStore(subscribe, () => held);
}
