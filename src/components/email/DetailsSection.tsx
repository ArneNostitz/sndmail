import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { useUIStore } from "@/stores/uiStore";

interface DetailsSectionProps {
  /** Remembered by this id when folded, across emails and restarts. */
  id: string;
  title: string;
  count?: number;
  /** Shown at the right of the heading. */
  action?: ReactNode;
  children: ReactNode;
}

/** One foldable part of the side panel. Every part shares this heading. */
export function DetailsSection({ id, title, count, action, children }: DetailsSectionProps) {
  const collapsed = useUIStore((s) => s.collapsedDetails.includes(id));
  const toggle = useUIStore((s) => s.toggleDetailsSection);

  return (
    <section aria-label={title} className="border-t border-border-secondary px-3 py-2">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => toggle(id)}
          aria-expanded={!collapsed}
          className="flex min-w-0 flex-1 items-center gap-1 rounded text-left text-xs font-semibold text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        >
          <ChevronRight
            size={12}
            className={`shrink-0 text-text-tertiary transition-transform ${collapsed ? "" : "rotate-90"}`}
          />
          <span className="truncate">{title}</span>
          {!!count && <span className="shrink-0 font-normal text-text-tertiary">{count}</span>}
        </button>
        {action}
      </div>
      {!collapsed && <div className="pb-1 pt-1">{children}</div>}
    </section>
  );
}
