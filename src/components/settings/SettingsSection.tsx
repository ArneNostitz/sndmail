import { ChevronRight } from "lucide-react";

const TITLE_CLASS = "text-xs font-semibold uppercase tracking-wider text-text-tertiary";

/** Shared section chrome for settings panes (SettingsPage and per-account detail). */
export function Section({
  title,
  children,
  action,
  folded = false,
}: {
  title: string;
  children: React.ReactNode;
  /** Optional control rendered on the right of the section heading */
  action?: React.ReactNode;
  /** Start closed: for editors and settings most people never open. */
  folded?: boolean;
}) {
  if (folded) {
    return (
      <details className="group/section">
        <summary className="flex items-center gap-1.5 cursor-pointer list-none rounded focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
          <ChevronRight
            size={14}
            aria-hidden="true"
            className="text-text-tertiary transition-transform group-open/section:rotate-90"
          />
          <h3 className={TITLE_CLASS}>{title}</h3>
        </summary>
        <div className="space-y-3 mt-3">{children}</div>
      </details>
    );
  }
  return (
    <div>
      <div className="flex items-center justify-between gap-3 mb-3">
        <h3 className={TITLE_CLASS}>{title}</h3>
        {action}
      </div>
      <div className="space-y-3">{children}</div>
    </div>
  );
}
