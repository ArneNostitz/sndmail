import { getDb } from "@/services/db/connection";
import {
  deleteFilter,
  getFiltersForAccount,
  insertFilter,
  updateFilter,
  type DbFilterRule,
  type FilterActions,
  type FilterCriteria,
} from "@/services/db/filters";
import { addThreadLabel, runBulkAction } from "@/services/emailActions";

/** The label a rule gives everything from this address, if that is all it does. */
function senderLabel(rule: DbFilterRule, address: string): string | null {
  try {
    const { from, ...otherCriteria } = JSON.parse(rule.criteria_json) as FilterCriteria;
    const { applyLabel, ...otherActions } = JSON.parse(rule.actions_json) as FilterActions;
    const only = ![...Object.values(otherCriteria), ...Object.values(otherActions)].some(Boolean);
    return only && applyLabel && from?.trim().toLowerCase() === address.trim().toLowerCase() ? applyLabel : null;
  } catch {
    return null;
  }
}

/** Ids of the labels new mail from this sender gets. */
export async function getSenderLabelIds(accountId: string, address: string): Promise<string[]> {
  const rules = await getFiltersForAccount(accountId);
  return rules.flatMap((rule) => (rule.is_enabled ? senderLabel(rule, address) ?? [] : []));
}

/**
 * Label everything from one address: a mail rule for what is still to come,
 * and the label itself on the conversations already here. Mail in Trash and
 * Spam is left alone, and nothing leaves the folder it is in.
 */
export async function labelSender(
  accountId: string,
  address: string,
  label: { id: string; name: string },
): Promise<{ labeled: number; failed: number }> {
  const rules = await getFiltersForAccount(accountId);
  const existing = rules.find((rule) => senderLabel(rule, address) === label.id);
  if (!existing) {
    await insertFilter({
      accountId,
      name: `${address} → ${label.name}`,
      criteria: { from: address },
      actions: { applyLabel: label.id },
    });
  } else if (!existing.is_enabled) {
    await updateFilter(existing.id, { isEnabled: true });
  }

  const db = await getDb();
  const rows = await db.select<{ thread_id: string }[]>(
    `SELECT DISTINCT m.thread_id FROM messages m
     WHERE m.account_id = $1 AND LOWER(TRIM(m.from_address)) = LOWER(TRIM($2))
       AND NOT EXISTS (
         SELECT 1 FROM thread_labels tl
         WHERE tl.account_id = m.account_id AND tl.thread_id = m.thread_id
           AND tl.label_id IN ($3, 'TRASH', 'SPAM')
       )`,
    [accountId, address, label.id],
  );
  const { failed } = await runBulkAction(
    rows.map((row) => ({ accountId, threadId: row.thread_id })),
    async ({ threadId }) => {
      const result = await addThreadLabel(accountId, threadId, label.id);
      if (!result.success) throw new Error(result.error);
    },
  );
  return { labeled: rows.length - failed, failed };
}

/** Stop labelling new mail from this sender. Labels already given stay. */
export async function stopLabelingSender(accountId: string, address: string, labelId: string): Promise<void> {
  for (const rule of await getFiltersForAccount(accountId)) {
    if (senderLabel(rule, address) === labelId) await deleteFilter(rule.id);
  }
}
