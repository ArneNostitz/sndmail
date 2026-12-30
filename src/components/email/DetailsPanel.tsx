import type { ReactNode } from "react";
import { X } from "lucide-react";

/** The one panel beside an email: a heading, and one scroll for all its parts. */
export function DetailsPanel({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  return (
    <aside aria-label="Details" className="flex h-full w-full flex-col bg-bg-primary">
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-border-secondary pl-3 pr-1.5">
        <h2 className="text-xs font-semibold text-text-primary">Details</h2>
        <button onClick={onClose} aria-label="Hide side panel" className="toolbar-icon-button h-7 w-7">
          <X size={14} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </aside>
  );
}
