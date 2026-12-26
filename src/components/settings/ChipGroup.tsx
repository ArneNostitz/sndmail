/** Pick any number of short options: categories, mailboxes. */
export function ChipGroup({
  label,
  options,
  selected,
  onChange,
}: {
  label: string;
  options: readonly { value: string; label: string }[];
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
}) {
  return (
    <div>
      <span className="text-sm text-text-secondary">{label}</span>
      <div role="group" aria-label={label} className="flex flex-wrap gap-2 mt-2">
        {options.map(({ value, label: text }) => {
          const on = selected.has(value);
          return (
            <button
              key={value}
              aria-pressed={on}
              onClick={() => {
                const next = new Set(selected);
                if (on) next.delete(value);
                else next.add(value);
                onChange(next);
              }}
              className={`px-2.5 py-1 text-xs rounded-full transition-colors border ${
                on
                  ? "bg-accent/15 text-accent border-accent/30"
                  : "bg-bg-tertiary text-text-tertiary border-border-primary hover:text-text-primary"
              }`}
            >
              {text}
            </button>
          );
        })}
      </div>
    </div>
  );
}
