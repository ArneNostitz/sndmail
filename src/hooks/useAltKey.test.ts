import { act, renderHook } from "@testing-library/react";
import { useAltKey, watchAltKey } from "./useAltKey";

const fire = (target: EventTarget, type: string, altKey: boolean) =>
  act(() => { target.dispatchEvent(new MouseEvent(type, { altKey })); });

it("follows ⌥ by key, by pointer and inside an email frame, and lets go on blur", () => {
  const { result, unmount } = renderHook(() => useAltKey());
  expect(result.current).toBe(false);
  fire(window, "keydown", true);
  expect(result.current).toBe(true);
  fire(window, "keyup", false);
  expect(result.current).toBe(false);

  fire(window, "mousemove", true);
  expect(result.current).toBe(true);
  act(() => { window.dispatchEvent(new Event("blur")); });
  expect(result.current).toBe(false);

  const frame = document.implementation.createHTMLDocument();
  const unwatch = watchAltKey(frame);
  fire(frame, "keydown", true);
  expect(result.current).toBe(true);
  unwatch();
  fire(frame, "keyup", false);
  expect(result.current).toBe(true);

  unmount();
  expect(renderHook(() => useAltKey()).result.current).toBe(false);
});
