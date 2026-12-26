import type { Label } from "@/stores/labelStore";
import { Tooltip } from "@/components/ui/Tooltip";

interface LabelChipsProps {
  labels: Label[];
  /** How many to name before the rest become "+2" */
  max?: number;
}

/** The labels on a mail, in their Gmail colours. */
export function LabelChips({ labels, max = Infinity }: LabelChipsProps) {
  if (labels.length === 0) return null;
  const hidden = labels.slice(max);
  return (
    <>
      {labels.slice(0, max).map((label) => (
        <Tooltip key={label.id} content={label.name}>
          <span
            data-testid="label-chip"
            className="max-w-24 shrink-0 truncate whitespace-nowrap rounded-full bg-bg-tertiary px-1.5 text-[0.625rem] leading-normal text-text-secondary"
            style={label.colorBg ? { backgroundColor: label.colorBg, color: label.colorFg ?? "#ffffff" } : undefined}
          >
            {/* Gmail nests labels as "Parent/Child"; the last part is the name people use */}
            {label.name.split("/").pop() || label.name}
          </span>
        </Tooltip>
      ))}
      {hidden.length > 0 && (
        <Tooltip content={hidden.map((l) => l.name).join(", ")}>
          <span className="shrink-0 text-[0.625rem] text-text-tertiary">+{hidden.length}</span>
        </Tooltip>
      )}
    </>
  );
}
