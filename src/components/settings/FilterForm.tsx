import { useEffect, useState, type FormEvent } from "react";
import { TextField } from "@/components/ui/TextField";
import { Tooltip } from "@/components/ui/Tooltip";
import { getLabelsForAccount, type DbLabel } from "@/services/db/labels";
import { insertFilter, updateFilter, type FilterActions, type FilterCriteria } from "@/services/db/filters";
import { ALL_CATEGORIES } from "@/services/db/threadCategories";
import { getSnoozePresets } from "@/services/snooze/presets";
import { reportError } from "@/stores/toastStore";

interface FilterFormProps {
  /** The mailbox the rule belongs to: labels and rules are per account. */
  accountId: string;
  /** Set when changing a rule that exists. */
  filterId?: string;
  name?: string;
  criteria?: FilterCriteria;
  actions?: FilterActions;
  onSaved: () => void;
  onCancel: () => void;
}

const TOGGLES: {
  key: "addTask" | "important" | "star" | "pin" | "markRead" | "archive" | "trash" | "notify";
  label: string;
  hint?: string;
}[] = [
  { key: "addTask", label: "Add to Tasks", hint: "Makes a task with the email's subject, linked to the email. One open task per conversation" },
  { key: "important", label: "Mark as important", hint: "Shows it under Important in the inbox by starring it, and marks it as important in Gmail" },
  { key: "star", label: "Star" },
  { key: "pin", label: "Pin to top" },
  { key: "markRead", label: "Mark as read" },
  { key: "archive", label: "Archive" },
  { key: "trash", label: "Trash" },
  { key: "notify", label: "Notify me", hint: "Always notify for a message this rule matches, whatever the notification filters say" },
];

function Choice<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T | undefined;
  options: { value: T; label: string }[];
  onChange: (value: T | undefined) => void;
}) {
  return (
    <label className="flex items-center gap-2">
      <span className="text-xs text-text-secondary w-20">{label}</span>
      <select
        value={value ?? ""}
        onChange={(e) => onChange(options.find((option) => option.value === e.target.value)?.value)}
        className="flex-1 bg-bg-tertiary text-text-primary text-xs px-2 py-1 rounded border border-border-primary"
      >
        <option value="">None</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </label>
  );
}

/** Only what is filled in, trimmed. */
function filled<T extends object>(values: T): T {
  return Object.fromEntries(
    Object.entries(values)
      .map(([key, value]) => [key, typeof value === "string" ? value.trim() : value])
      .filter(([, value]) => Boolean(value)),
  ) as T;
}

/** The fields of one mail rule. The starting values are read once, on mount. */
export function FilterForm({
  accountId,
  filterId,
  name: initialName = "",
  criteria: initialCriteria = {},
  actions: initialActions = {},
  onSaved,
  onCancel,
}: FilterFormProps) {
  const [labels, setLabels] = useState<DbLabel[]>([]);
  const [name, setName] = useState(initialName);
  const [criteria, setCriteria] = useState(initialCriteria);
  const [actions, setActions] = useState(initialActions);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let current = true;
    getLabelsForAccount(accountId)
      .then((all) => { if (current) setLabels(all.filter((label) => label.type === "user")); })
      .catch((err) => reportError("Could not load the labels", err));
    return () => { current = false; };
  }, [accountId]);

  // A rule without an action would match mail and do nothing
  const canSave = name.trim() !== "" && Object.keys(filled(actions)).length > 0 && !saving;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSave) return;
    const rule = { name: name.trim(), criteria: filled(criteria), actions: filled(actions) };
    setSaving(true);
    try {
      if (filterId) await updateFilter(filterId, rule);
      else await insertFilter({ accountId, ...rule });
      onSaved();
    } catch (err) {
      reportError("Could not save the rule", err);
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <label className="flex items-center gap-2">
        <span className="text-xs text-text-secondary w-20">Rule name</span>
        <TextField
          className="flex-1"
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name this rule"
        />
      </label>

      <div>
        <div className="text-xs font-medium text-text-secondary mb-1.5">Match criteria</div>
        <div className="space-y-1.5">
          <label className="flex items-center gap-2">
            <span className="text-xs text-text-secondary w-20">From</span>
            <TextField
              className="flex-1"
              type="text"
              value={criteria.from ?? ""}
              onChange={(e) => setCriteria({ ...criteria, from: e.target.value })}
              placeholder="From contains..."
            />
          </label>
          <label className="flex items-center gap-2">
            <span className="text-xs text-text-secondary w-20">To</span>
            <TextField
              className="flex-1"
              type="text"
              value={criteria.to ?? ""}
              onChange={(e) => setCriteria({ ...criteria, to: e.target.value })}
              placeholder="To contains..."
            />
          </label>
          <label className="flex items-center gap-2">
            <span className="text-xs text-text-secondary w-20">Subject</span>
            <TextField
              className="flex-1"
              type="text"
              value={criteria.subject ?? ""}
              onChange={(e) => setCriteria({ ...criteria, subject: e.target.value })}
              placeholder="Subject contains..."
            />
          </label>
          <label className="flex items-center gap-2">
            <span className="text-xs text-text-secondary w-20">Body</span>
            <TextField
              className="flex-1"
              type="text"
              value={criteria.body ?? ""}
              onChange={(e) => setCriteria({ ...criteria, body: e.target.value })}
              placeholder="Body contains..."
            />
          </label>
          <label className="flex items-center gap-1.5 text-xs text-text-secondary">
            <input
              type="checkbox"
              checked={criteria.hasAttachment ?? false}
              onChange={(e) => setCriteria({ ...criteria, hasAttachment: e.target.checked })}
              className="rounded"
            />
            Has attachment
          </label>
        </div>
      </div>

      <div>
        <div className="text-xs font-medium text-text-secondary mb-1.5">Actions</div>
        <div className="space-y-1.5">
          {labels.length > 0 && (
            <Choice
              label="Apply label"
              value={actions.applyLabel}
              options={labels.map((label) => ({ value: label.id, label: label.name }))}
              onChange={(applyLabel) => setActions({ ...actions, applyLabel })}
            />
          )}
          <Choice
            label="Category"
            value={actions.category}
            options={ALL_CATEGORIES.map((category) => ({ value: category, label: category }))}
            onChange={(category) => setActions({ ...actions, category })}
          />
          <Choice
            label="Snooze until"
            value={actions.snooze}
            options={getSnoozePresets().map(({ id, label }) => ({ value: id, label }))}
            onChange={(snooze) => setActions({ ...actions, snooze })}
          />
          <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 pt-1">
            {TOGGLES.map(({ key, label, hint }) => {
              const toggle = (
                <label key={key} className="flex items-center gap-1.5 text-xs text-text-secondary">
                  <input
                    type="checkbox"
                    checked={actions[key] ?? false}
                    onChange={(e) => setActions({ ...actions, [key]: e.target.checked })}
                    className="rounded"
                  />
                  {label}
                </label>
              );
              return hint ? <Tooltip key={key} content={hint}>{toggle}</Tooltip> : toggle;
            })}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={!canSave}
          className="px-3 py-1.5 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50"
        >
          {filterId ? "Update" : "Save"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary rounded-md transition-colors"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
