import { useEffect, useState, type FormEvent } from "react";
import { TextField } from "@/components/ui/TextField";
import { Tooltip } from "@/components/ui/Tooltip";
import { getLabelsForAccount, type DbLabel } from "@/services/db/labels";
import { insertFilter, updateFilter, type FilterActions, type FilterCriteria } from "@/services/db/filters";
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
            <div className="flex items-center gap-2">
              <span className="text-xs text-text-secondary w-20">Apply label</span>
              <select
                value={actions.applyLabel ?? ""}
                onChange={(e) => setActions({ ...actions, applyLabel: e.target.value })}
                className="flex-1 bg-bg-tertiary text-text-primary text-xs px-2 py-1 rounded border border-border-primary"
              >
                <option value="">None</option>
                {labels.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </select>
            </div>
          )}
          <div className="flex flex-wrap gap-3">
            <label className="flex items-center gap-1.5 text-xs text-text-secondary">
              <input type="checkbox" checked={actions.archive ?? false} onChange={(e) => setActions({ ...actions, archive: e.target.checked })} className="rounded" />
              Archive
            </label>
            <label className="flex items-center gap-1.5 text-xs text-text-secondary">
              <input type="checkbox" checked={actions.star ?? false} onChange={(e) => setActions({ ...actions, star: e.target.checked })} className="rounded" />
              Star
            </label>
            <label className="flex items-center gap-1.5 text-xs text-text-secondary">
              <input type="checkbox" checked={actions.markRead ?? false} onChange={(e) => setActions({ ...actions, markRead: e.target.checked })} className="rounded" />
              Mark as read
            </label>
            <label className="flex items-center gap-1.5 text-xs text-text-secondary">
              <input type="checkbox" checked={actions.trash ?? false} onChange={(e) => setActions({ ...actions, trash: e.target.checked })} className="rounded" />
              Trash
            </label>
            <Tooltip content="Always notify for a message this rule matches, whatever the notification filters say"><label
              className="flex items-center gap-1.5 text-xs text-text-secondary"

            >
              <input type="checkbox" checked={actions.notify ?? false} onChange={(e) => setActions({ ...actions, notify: e.target.checked })} className="rounded" />
              Notify me
            </label></Tooltip>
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
