import { useState, useEffect, useCallback, useMemo } from "react";
import { Trash2, Pencil } from "lucide-react";
import { Tooltip } from "@/components/ui/Tooltip";
import { useAccountStore } from "@/stores/accountStore";
import {
  getFiltersForAccount,
  updateFilter,
  deleteFilter,
  type DbFilterRule,
  type FilterCriteria,
  type FilterActions,
} from "@/services/db/filters";
import { FilterForm } from "./FilterForm";

function parseRule(rule: DbFilterRule) {
  let criteria: FilterCriteria = {};
  let actions: FilterActions = {};
  try { criteria = JSON.parse(rule.criteria_json); } catch { /* empty */ }
  try { actions = JSON.parse(rule.actions_json); } catch { /* empty */ }
  return { filterId: rule.id, name: rule.name, criteria, actions };
}

export function FilterEditor() {
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const [filters, setFilters] = useState<DbFilterRule[]>([]);
  /** The rule in the form: one being changed, "new", or null when it is closed. */
  const [editing, setEditing] = useState<DbFilterRule | "new" | null>(null);

  const loadFilters = useCallback(async () => {
    if (!activeAccountId) return;
    const f = await getFiltersForAccount(activeAccountId);
    setFilters(f);
  }, [activeAccountId]);

  useEffect(() => {
    if (!activeAccountId) return;
    loadFilters();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadFilters is stable, only re-run on activeAccountId change
  }, [activeAccountId]);

  const handleDelete = useCallback(async (id: string) => {
    await deleteFilter(id);
    if (editing !== "new" && editing?.id === id) setEditing(null);
    await loadFilters();
  }, [editing, loadFilters]);

  const handleToggleEnabled = useCallback(async (filter: DbFilterRule) => {
    await updateFilter(filter.id, { isEnabled: filter.is_enabled !== 1 });
    await loadFilters();
  }, [loadFilters]);

  const filterDescriptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const filter of filters) {
      try {
        const c = JSON.parse(filter.criteria_json) as FilterCriteria;
        const parts: string[] = [];
        if (c.from) parts.push(`from: ${c.from}`);
        if (c.to) parts.push(`to: ${c.to}`);
        if (c.subject) parts.push(`subject: ${c.subject}`);
        if (c.body) parts.push(`body: ${c.body}`);
        if (c.hasAttachment) parts.push("has attachment");
        map.set(filter.id, parts.join(", ") || "No criteria");
      } catch {
        map.set(filter.id, "Invalid criteria");
      }
    }
    return map;
  }, [filters]);

  return (
    <div className="space-y-3">
      {filters.map((filter) => (
        <div
          key={filter.id}
          className="flex items-center justify-between py-2 px-3 bg-bg-secondary rounded-md"
        >
          <div className="flex-1 min-w-0">
            <div className="text-sm font-medium text-text-primary flex items-center gap-2">
              {filter.name}
              {filter.is_enabled !== 1 && (
                <span className="text-[0.625rem] bg-bg-tertiary text-text-tertiary px-1.5 py-0.5 rounded">
                  Disabled
                </span>
              )}
            </div>
            <div className="text-xs text-text-tertiary truncate">
              {filterDescriptions.get(filter.id) ?? "No criteria"}
            </div>
          </div>
          <div className="flex items-center gap-1">
            <Tooltip content={filter.is_enabled === 1 ? "Disable" : "Enable"}><button
              onClick={() => handleToggleEnabled(filter)}
              className={`w-8 h-4 rounded-full transition-colors relative ${
                filter.is_enabled === 1 ? "bg-accent" : "bg-bg-tertiary"
              }`}

            >
              <span
                className={`absolute top-0.5 left-0.5 w-3 h-3 bg-white rounded-full transition-transform shadow ${
                  filter.is_enabled === 1 ? "translate-x-4" : ""
                }`}
              />
            </button></Tooltip>
            <button
              onClick={() => setEditing(filter)}
              className="p-1 text-text-tertiary hover:text-text-primary"
            >
              <Pencil size={13} />
            </button>
            <button
              onClick={() => handleDelete(filter.id)}
              className="p-1 text-text-tertiary hover:text-danger"
            >
              <Trash2 size={13} />
            </button>
          </div>
        </div>
      ))}

      {editing && activeAccountId ? (
        <div className="border border-border-primary rounded-md p-3">
          <FilterForm
            key={editing === "new" ? "new" : editing.id}
            accountId={activeAccountId}
            {...(editing === "new" ? {} : parseRule(editing))}
            onSaved={() => { setEditing(null); void loadFilters(); }}
            onCancel={() => setEditing(null)}
          />
        </div>
      ) : (
        <button
          onClick={() => setEditing("new")}
          className="text-xs text-accent hover:text-accent-hover"
        >
          + Add filter
        </button>
      )}
    </div>
  );
}
