import { create } from "zustand";

/** One thing the user did that can still be taken back. */
export interface UndoOffer {
  id: string;
  /** What was done: "3 conversations archived" */
  text: string;
}

interface UndoState {
  /** Still open to undo, newest last */
  offers: UndoOffer[];
  /**
   * Mail deleted for good that the server has not been told about yet. Its rows
   * are still in the database, so that undo has something to bring back, and
   * whatever shows mail leaves these out.
   */
  hiddenThreadIds: Set<string>;
  hiddenMessageIds: Set<string>;
  offer: (offer: UndoOffer) => void;
  withdraw: (id: string) => void;
  hide: (hidden: { threadId?: string; messageIds?: string[] }) => void;
  unhide: (hidden: { threadId?: string; messageIds?: string[] }) => void;
}

export const useUndoStore = create<UndoState>((set) => ({
  offers: [],
  hiddenThreadIds: new Set(),
  hiddenMessageIds: new Set(),
  offer: (offer) => set((s) => ({ offers: [...s.offers, offer] })),
  withdraw: (id) => set((s) => ({ offers: s.offers.filter((o) => o.id !== id) })),
  hide: ({ threadId, messageIds = [] }) =>
    set((s) => ({
      hiddenThreadIds: threadId ? new Set([...s.hiddenThreadIds, threadId]) : s.hiddenThreadIds,
      hiddenMessageIds: new Set([...s.hiddenMessageIds, ...messageIds]),
    })),
  unhide: ({ threadId, messageIds = [] }) =>
    set((s) => ({
      hiddenThreadIds: new Set([...s.hiddenThreadIds].filter((id) => id !== threadId)),
      hiddenMessageIds: new Set([...s.hiddenMessageIds].filter((id) => !messageIds.includes(id))),
    })),
}));
