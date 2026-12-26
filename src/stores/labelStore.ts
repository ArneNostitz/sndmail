import { create } from "zustand";
import { getLabelsForAccount, deleteLabel as dbDeleteLabel, updateLabelSortOrder, type DbLabel } from "@/services/db/labels";
import { upsertLabel } from "@/services/db/labels";
import { getGmailClient } from "@/services/gmail/tokenManager";
import { useAccountStore } from "@/stores/accountStore";

export interface Label {
  id: string;
  accountId: string;
  name: string;
  type: string;
  colorBg: string | null;
  colorFg: string | null;
  sortOrder: number;
}

// System labels that are already shown as nav items in the sidebar
const SYSTEM_LABEL_IDS = new Set([
  "INBOX",
  "SENT",
  "DRAFT",
  "TRASH",
  "SPAM",
  "STARRED",
  "UNREAD",
  "IMPORTANT",
  "SNOOZED",
  "CHAT",
]);

const CATEGORY_PREFIX = "CATEGORY_";

export function isSystemLabel(id: string): boolean {
  return SYSTEM_LABEL_IDS.has(id) || id.startsWith(CATEGORY_PREFIX);
}

/** The labels a user made — what a row or an open mail shows. Never "All Mail", "Inbox" and the like. */
export function userLabelsOf(
  labelsByAccount: Record<string, Label[]>,
  accountId: string,
  labelIds: readonly string[],
): Label[] {
  return (labelsByAccount[accountId] ?? []).filter((l) => l.type === "user" && labelIds.includes(l.id));
}

/** A label by name, with its id in each mailbox: ids mean nothing outside their own. */
export interface SharedLabel {
  name: string;
  colorBg: string | null;
  colorFg: string | null;
  ids: Record<string, string>;
}

/** The labels that every one of these mailboxes has. */
export function sharedLabels(
  labelsByAccount: Record<string, Label[]>,
  accountIds: readonly string[],
): SharedLabel[] {
  const [first, ...rest] = [...new Set(accountIds)];
  if (!first) return [];
  return (labelsByAccount[first] ?? []).filter((l) => l.type === "user").flatMap((label) => {
    const ids: Record<string, string> = { [first]: label.id };
    for (const accountId of rest) {
      const match = labelsByAccount[accountId]?.find((l) => l.type === "user" && l.name.toLowerCase() === label.name.toLowerCase());
      if (!match) return [];
      ids[accountId] = match.id;
    }
    return [{ name: label.name, colorBg: label.colorBg, colorFg: label.colorFg, ids }];
  });
}

function toLabels(dbLabels: DbLabel[]): Label[] {
  return dbLabels
    .filter((l) => !isSystemLabel(l.id))
    .map((l) => ({
      id: l.id,
      accountId: l.account_id,
      name: l.name,
      type: l.type,
      colorBg: l.color_bg,
      colorFg: l.color_fg,
      sortOrder: l.sort_order,
    }));
}

interface LabelState {
  /** Labels of the mailbox selected in the sidebar */
  labels: Label[];
  /** Labels of every mailbox — a unified list needs each thread's own */
  labelsByAccount: Record<string, Label[]>;
  isLoading: boolean;
  loadLabels: (accountId: string) => Promise<void>;
  /** Fill `labelsByAccount` without touching the sidebar's `labels` */
  loadAccountLabels: (accountIds: string[]) => Promise<void>;
  /** The id of the label with this name, made in Gmail if the mailbox has none */
  ensureLabel: (accountId: string, name: string) => Promise<string>;
  clearLabels: () => void;
  createLabel: (accountId: string, name: string, color?: { textColor: string; backgroundColor: string }) => Promise<void>;
  updateLabel: (accountId: string, labelId: string, updates: { name?: string; color?: { textColor: string; backgroundColor: string } | null }) => Promise<void>;
  deleteLabel: (accountId: string, labelId: string) => Promise<void>;
  reorderLabels: (accountId: string, labelIds: string[]) => Promise<void>;
}

export const useLabelStore = create<LabelState>((set, get) => ({
  labels: [],
  labelsByAccount: {},
  isLoading: false,

  loadLabels: async (accountId: string) => {
    set({ isLoading: true });
    try {
      const labels = toLabels(await getLabelsForAccount(accountId));
      set((s) => ({ labels, labelsByAccount: { ...s.labelsByAccount, [accountId]: labels }, isLoading: false }));
    } catch (err) {
      console.error("Failed to load labels:", err);
      set({ isLoading: false });
    }
  },

  loadAccountLabels: async (accountIds: string[]) => {
    try {
      const loaded = await Promise.all(
        accountIds.map(async (id) => [id, toLabels(await getLabelsForAccount(id))] as const),
      );
      set((s) => ({ labelsByAccount: { ...s.labelsByAccount, ...Object.fromEntries(loaded) } }));
    } catch (err) {
      console.error("Failed to load labels:", err);
    }
  },

  ensureLabel: async (accountId: string, name: string) => {
    const existing = get().labelsByAccount[accountId]
      ?.find((l) => l.type === "user" && l.name.toLowerCase() === name.toLowerCase());
    if (existing) return existing.id;
    const client = await getGmailClient(accountId);
    const created = await client.createLabel(name);
    await upsertLabel({ id: created.id, accountId, name: created.name, type: "user" });
    // The sidebar shows the active mailbox only
    if (useAccountStore.getState().activeAccountId === accountId) await get().loadLabels(accountId);
    else await get().loadAccountLabels([accountId]);
    return created.id;
  },

  clearLabels: () => set({ labels: [], isLoading: false }),

  createLabel: async (accountId: string, name: string, color?: { textColor: string; backgroundColor: string }) => {
    const client = await getGmailClient(accountId);
    const gmailLabel = await client.createLabel(name, color);
    await upsertLabel({
      id: gmailLabel.id,
      accountId,
      name: gmailLabel.name,
      type: gmailLabel.type,
      colorBg: gmailLabel.color?.backgroundColor ?? null,
      colorFg: gmailLabel.color?.textColor ?? null,
    });
    await get().loadLabels(accountId);
  },

  updateLabel: async (accountId: string, labelId: string, updates: { name?: string; color?: { textColor: string; backgroundColor: string } | null }) => {
    const client = await getGmailClient(accountId);
    const gmailLabel = await client.updateLabel(labelId, updates);
    await upsertLabel({
      id: gmailLabel.id,
      accountId,
      name: gmailLabel.name,
      type: gmailLabel.type,
      colorBg: gmailLabel.color?.backgroundColor ?? null,
      colorFg: gmailLabel.color?.textColor ?? null,
    });
    await get().loadLabels(accountId);
  },

  deleteLabel: async (accountId: string, labelId: string) => {
    const client = await getGmailClient(accountId);
    await client.deleteLabel(labelId);
    await dbDeleteLabel(accountId, labelId);
    await get().loadLabels(accountId);
  },

  reorderLabels: async (accountId: string, labelIds: string[]) => {
    const labelOrders = labelIds.map((id, index) => ({ id, sortOrder: index }));
    await updateLabelSortOrder(accountId, labelOrders);
    await get().loadLabels(accountId);
  },
}));
