import { useEffect, type RefObject } from "react";
import { findTodoTarget, scrollParent, todoTargetBox } from "@/services/tasks/taskSource";
import type { DbTask } from "@/services/db/tasks";
import { useTaskStore } from "@/stores/taskStore";

/** How long a message gets to unfold and draw the text before giving up. */
const FIND_MS = 2000;
/** Bodies above the text are still finding their height when it appears. */
const SETTLE_MS = 400;
/** How long the line stays drawn, so the eye can follow it. */
const SHOW_MS = 1600;

/** Scroll to the text a task was made from and draw its line for a moment. */
export function useRevealTodo(
  rootRef: RefObject<HTMLElement | null>,
  request: DbTask | null,
  onDone: () => void,
): void {
  useEffect(() => {
    if (!request) return;
    const taskId = request.id;
    const startedAt = performance.now();
    let foundAt: number | null = null;
    let frame = 0;

    const step = (now: number) => {
      const root = rootRef.current;
      const target = root ? findTodoTarget(root, taskId) : null;
      const box = target && todoTargetBox(target);
      if (target && box) {
        if (foundAt === null) {
          foundAt = now;
          useTaskStore.getState().flashTask(taskId, SHOW_MS);
        }
        const scroller = scrollParent(target.frame ?? target.elements[0]!);
        if (scroller) {
          const view = scroller.getBoundingClientRect();
          scroller.scrollTop += (box.top + box.bottom) / 2 - (view.top + view.height / 2);
        }
      }
      if (foundAt === null ? now - startedAt > FIND_MS : now - foundAt > SETTLE_MS) {
        onDone();
        return;
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one run per request
  }, [request]);
}
