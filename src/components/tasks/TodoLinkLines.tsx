import { useEffect, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTaskStore } from "@/stores/taskStore";
import { findTodoTarget, scrollParent, todoLine, todoTargetBox } from "@/services/tasks/taskSource";

/** The row to draw from: the one under the pointer when a task has several. */
function findRow(root: HTMLElement, taskId: string): HTMLElement | null {
  const rows = [
    ...root.querySelectorAll<HTMLElement>(`[data-todo-row=${JSON.stringify(taskId)}]`),
  ].filter((row) => row.getClientRects().length > 0);
  return rows.find((row) => row.matches(":hover")) ?? rows[0] ?? null;
}

/**
 * The line between a task and the text it was made from, drawn while either
 * end is hovered. It is re-measured every frame while it shows, because both
 * ends move independently: two panes scroll and the mail reflows as its images
 * arrive. Rendered into the body so no pane can clip it.
 */
export function TodoLinkLines({ rootRef }: { rootRef: RefObject<HTMLElement | null> }) {
  const taskId = useTaskStore((s) => s.hoveredTaskId);
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    if (!taskId) return;
    let frame = 0;
    let active: HTMLElement[] = [];

    const draw = () => {
      frame = requestAnimationFrame(draw);
      const svg = svgRef.current;
      const root = rootRef.current;
      if (!svg || !root) return;

      const target = findTodoTarget(root, taskId);
      const elements = target?.elements ?? [];
      // A re-rendered mail draws new marks, so compare rather than set once
      if (elements.length !== active.length || elements.some((el, i) => el !== active[i])) {
        for (const el of active) el.removeAttribute("data-active");
        for (const el of elements) el.setAttribute("data-active", "");
        active = elements;
      }

      const row = findRow(root, taskId);
      const text = target && todoTargetBox(target);
      if (!row || !target || !text) {
        svg.style.visibility = "hidden";
        return;
      }
      const line = todoLine(
        row.getBoundingClientRect(),
        scrollParent(row)?.getBoundingClientRect() ?? null,
        text,
        scrollParent(target.frame ?? target.elements[0]!)?.getBoundingClientRect() ?? null,
      );
      const [path, start, end] = svg.children;
      path!.setAttribute("d", line.path);
      path!.setAttribute("stroke-dasharray", line.reachesText ? "none" : "4 4");
      start!.setAttribute("cx", String(line.from.x));
      start!.setAttribute("cy", String(line.from.y));
      end!.setAttribute("cx", String(line.to.x));
      end!.setAttribute("cy", String(line.to.y));
      svg.style.visibility = "visible";
    };
    draw();

    return () => {
      cancelAnimationFrame(frame);
      for (const el of active) el.removeAttribute("data-active");
    };
  }, [taskId, rootRef]);

  if (!taskId) return null;
  return createPortal(
    <svg
      ref={svgRef}
      aria-hidden="true"
      data-testid="todo-link-line"
      className="pointer-events-none fixed inset-0 z-40 h-full w-full text-accent"
      style={{ visibility: "hidden" }}
    >
      <path fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
      <circle r={3.5} fill="currentColor" />
      <circle r={3.5} fill="currentColor" />
    </svg>,
    document.body,
  );
}
