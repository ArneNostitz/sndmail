import { create } from "zustand";
import type { RowNote } from "@/utils/rowNote";
import { useUIStore } from "./uiStore";

/** Matches the .thread-exit transition in globals.css */
export const THREAD_EXIT_MS = 200;
/**
 * How long a row says what is happening to it, fade included. Long enough to
 * read, and under the 500ms reload debounce plus a server call, so a refresh
 * does not cut it short. Matches .thread-exit-noted in globals.css.
 */
export const ROW_NOTE_MS = 700;

export interface Thread {
  id: string;
  accountId: string;
  subject: string | null;
  snippet: string | null;
  lastMessageAt: number;
  messageCount: number;
  isRead: boolean;
  isStarred: boolean;
  isPinned: boolean;
  isMuted: boolean;
  hasAttachments: boolean;
  labelIds: string[];
  fromName: string | null;
  fromAddress: string | null;
  /**
   * Whether the newest message in the thread was written by the user.
   *
   * The list shows a "me:" marker in front of the snippet for these, so a
   * thread waiting on the other side is distinguishable at a glance from one
   * waiting on you. Optional — views that build a thread without the user's
   * own addresses to hand simply omit the marker.
   */
  lastFromMe?: boolean;
}

export interface SearchMatch {
  messageIds: Set<string>;
  excerpt: string | null;
  /** The email that put the conversation in this place of the results. */
  hit?: {
    fromName: string | null;
    fromAddress: string | null;
    snippet: string | null;
    date: number;
    sentByMe: number | null;
  };
}

interface ThreadState {
  threads: Thread[];
  threadMap: Map<string, Thread>;
  selectedThreadId: string | null;
  selectedThreadIds: Set<string>;
  isLoading: boolean;
  searchQuery: string;
  searchThreadIds: Set<string> | null; // null = no active search
  /** Folder the search covers; "current" is the one on screen. */
  searchScope: string;
  searchMatches: Map<string, SearchMatch>;
  /** Part of the hits is shown while the rest is still being found. */
  searchIncomplete: boolean;
  /**
   * Ids of the rows in the list, in display order, scrolled into view or not.
   *
   * `threads` is the mail of the current label, which is NOT what the
   * user sees: search results come from elsewhere, and read filters, bundles
   * and held threads all remove rows. Every selection works off this list, so
   * "select all" can never reach a thread that is not in the list.
   */
  visibleThreadIds: string[];
  /** The rest of a large folder or search is still being loaded. */
  listIncomplete: boolean;
  /** A "select all" made before every row was there: the rest joins it. */
  pendingSelect: "all" | "fromHere" | null;
  setVisibleThreadIds: (ids: string[], incomplete?: boolean) => void;
  setThreads: (threads: Thread[]) => void;
  selectThread: (id: string | null) => void;
  toggleThreadSelection: (id: string) => void;
  selectThreadRange: (id: string) => void;
  /** Row a range is measured from, and the row at its moving end */
  selectionAnchorId: string | null;
  selectionHeadId: string | null;
  /** Grow or shrink the selection by one row, from its moving end */
  extendSelection: (step: 1 | -1) => void;
  clearMultiSelect: () => void;
  selectAll: () => void;
  selectAllFromHere: () => void;
  setLoading: (loading: boolean) => void;
  updateThread: (id: string, updates: Partial<Thread>) => void;
  removeThread: (id: string) => void;
  removeThreads: (ids: string[]) => void;
  /** Threads currently playing their exit animation */
  removingThreadIds: Set<string>;
  /** What is happening to a row right now, shown on top of it */
  rowNotes: Map<string, RowNote>;
  /** Say what is happening on a row that stays in the list */
  showRowNote: (id: string, note: RowNote) => void;
  /**
   * Threads that can be opened without being in the list — following a link
   * from the contact sidebar, say. Kept apart from `threadMap` so reloading
   * the list neither drops them nor disturbs what the user is browsing.
   */
  cachedThreads: Map<string, Thread>;
  cacheThread: (thread: Thread) => void;
  cacheThreads: (threads: Thread[]) => void;
  /**
   * Fade a thread out, then drop it. The row is removed from the model only
   * after the animation, so an archive or move reads as the row leaving rather
   * than the list snapping shut. With a note, the row says what is happening to
   * it first.
   */
  beginThreadRemoval: (ids: string | string[], note?: RowNote) => void;
  /** Undone before the row was gone: it stays after all */
  cancelThreadRemoval: (ids: string[]) => void;
  setSearch: (
    query: string,
    threadIds: Set<string> | null,
    matches?: Map<string, SearchMatch>,
    incomplete?: boolean,
  ) => void;
  clearSearch: () => void;
  setSearchScope: (scope: string) => void;
  /**
   * When a search is cleared with a thread selected, this id tells the list
   * to scroll to it so the row stays in context.
   */
  focusThreadIdOnSearchClear: string | null;
  setFocusThreadIdOnSearchClear: (id: string | null) => void;
}

/** The removal each leaving row belongs to, so one can be called off */
const exits = new Map<string, object>();

/** Where a range starts: the row picked last, or else the open mail. */
function rangeAnchor(state: ThreadState): string | null {
  const { selectedThreadIds, selectionAnchorId, visibleThreadIds } = state;
  if (selectedThreadIds.size === 0) return state.selectedThreadId;
  if (selectionAnchorId && visibleThreadIds.includes(selectionAnchorId)) return selectionAnchorId;
  return [...selectedThreadIds].pop() ?? null;
}

/** The rows on screen from one to the other, both included. */
function rowsBetween(state: ThreadState, a: string, b: string): string[] {
  const from = state.visibleThreadIds.indexOf(a);
  const to = state.visibleThreadIds.indexOf(b);
  if (from === -1 || to === -1) return [];
  return state.visibleThreadIds
    .slice(Math.min(from, to), Math.max(from, to) + 1)
    .filter((id) => !state.removingThreadIds.has(id));
}

export const useThreadStore = create<ThreadState>((set, get) => ({
  threads: [],
  threadMap: new Map(),
  selectedThreadId: null,
  selectedThreadIds: new Set(),
  isLoading: false,
  searchQuery: "",
  searchThreadIds: null,
  searchScope: "current",
  searchMatches: new Map(),
  searchIncomplete: false,
  visibleThreadIds: [],
  listIncomplete: false,
  pendingSelect: null,
  selectionAnchorId: null,
  selectionHeadId: null,
  removingThreadIds: new Set<string>(),
  rowNotes: new Map<string, RowNote>(),
  cachedThreads: new Map<string, Thread>(),
  focusThreadIdOnSearchClear: null,

  setThreads: (threads) =>
    set((state) => ({
      threads,
      threadMap: new Map(threads.map((t) => [t.id, t])),
      // A reload replaces the list wholesale — nothing is mid-exit any more.
      // cachedThreads deliberately survives: a thread opened from the contact
      // sidebar is not part of the list and must keep rendering.
      removingThreadIds: new Set<string>(),
      rowNotes: new Map([...state.rowNotes].filter(([id]) => !state.removingThreadIds.has(id))),
    })),
  setVisibleThreadIds: (ids, incomplete = false) => {
    const { pendingSelect } = get();
    set((state) => {
      // A selection must never outlive the rows it was made on, or a later
      // bulk action would hit threads the user cannot see
      const visible = new Set(ids);
      const selectedThreadIds = new Set(
        [...state.selectedThreadIds].filter((id) => visible.has(id)),
      );
      return { visibleThreadIds: ids, selectedThreadIds, listIncomplete: incomplete };
    });
    if (pendingSelect === "all") get().selectAll();
    else if (pendingSelect === "fromHere") get().selectAllFromHere();
  },
  selectThread: (selectedThreadId) =>
    set({ selectedThreadId, selectedThreadIds: new Set(), pendingSelect: null, selectionAnchorId: null, selectionHeadId: null }),
  toggleThreadSelection: (id) =>
    set((state) => {
      const next = new Set(state.selectedThreadIds);
      // The open mail is highlighted, so it counts as selected already: adding
      // a second row must not quietly leave it out
      const open = state.selectedThreadId;
      if (next.size === 0 && open && state.visibleThreadIds.includes(open)) next.add(open);
      // With nothing ticked yet, the open mail itself gets ticked
      if (next.has(id) && state.selectedThreadIds.size > 0) {
        next.delete(id);
        return { selectedThreadIds: next, pendingSelect: null, selectionAnchorId: null, selectionHeadId: null };
      }
      next.add(id);
      return { selectedThreadIds: next, pendingSelect: null, selectionAnchorId: id, selectionHeadId: id };
    }),
  selectThreadRange: (id) => {
    const state = get();
    const anchor = rangeAnchor(state);
    if (!anchor) {
      set({ selectedThreadIds: new Set([id]), selectionAnchorId: id, selectionHeadId: id });
      return;
    }
    const target = rowsBetween(state, anchor, id);
    if (target.length === 0) return;
    const next = new Set(state.selectedThreadIds);
    // Moving the end of a range back lets go of the rows it passed; rows picked
    // outside the range stay
    if (anchor === state.selectionAnchorId && state.selectionHeadId && next.size > 0) {
      for (const row of rowsBetween(state, anchor, state.selectionHeadId)) next.delete(row);
    }
    for (const row of target) next.add(row);
    set({ selectedThreadIds: next, pendingSelect: null, selectionAnchorId: anchor, selectionHeadId: id });
  },
  extendSelection: (step) => {
    const state = get();
    const { visibleThreadIds: visible, removingThreadIds } = state;
    const anchor = rangeAnchor(state);
    const head = state.selectedThreadIds.size > 0 ? state.selectionHeadId : null;
    const from = [head, anchor].find((id) => id && visible.includes(id));
    let idx = from ? visible.indexOf(from) + step : 0;
    // A row that is fading out is passed over
    while (visible[idx] && removingThreadIds.has(visible[idx]!)) idx += step;
    const target = visible[idx] ?? from;
    if (!target) return;
    // Nothing in this list to start from: begin with its first row
    if (!from) set({ selectedThreadIds: new Set([target]), selectionAnchorId: target, selectionHeadId: target });
    else get().selectThreadRange(target);
  },
  clearMultiSelect: () =>
    set({ selectedThreadIds: new Set(), pendingSelect: null, selectionAnchorId: null, selectionHeadId: null }),
  selectAll: () => {
    // The whole list — in a search that is the hits, not the label behind them
    const { visibleThreadIds, removingThreadIds, listIncomplete } = get();
    set({
      pendingSelect: listIncomplete ? "all" : null,
      selectedThreadIds: new Set(visibleThreadIds.filter((id) => !removingThreadIds.has(id))),
      selectionAnchorId: null,
      selectionHeadId: null,
    });
  },
  selectAllFromHere: () => {
    const { visibleThreadIds, selectedThreadId, removingThreadIds, listIncomplete } = get();
    const idx = selectedThreadId ? visibleThreadIds.indexOf(selectedThreadId) : -1;
    const startIdx = idx === -1 ? 0 : idx;
    const ids = visibleThreadIds.slice(startIdx).filter((id) => !removingThreadIds.has(id));
    set((s) => ({
      pendingSelect: listIncomplete ? "fromHere" : null,
      selectedThreadIds: new Set([...s.selectedThreadIds, ...ids]),
      selectionAnchorId: null,
      selectionHeadId: null,
    }));
  },
  setLoading: (isLoading) => set({ isLoading }),
  updateThread: (id, updates) =>
    set((state) => {
      const threads = state.threads.map((t) =>
        t.id === id ? { ...t, ...updates } : t,
      );
      const threadMap = new Map(state.threadMap);
      const existing = threadMap.get(id);
      if (existing) threadMap.set(id, { ...existing, ...updates });
      // Search hits are drawn from the cache, so they have to change with it
      const cached = state.cachedThreads.get(id);
      if (!cached) return { threads, threadMap };
      const cachedThreads = new Map(state.cachedThreads);
      cachedThreads.set(id, { ...cached, ...updates });
      return { threads, threadMap, cachedThreads };
    }),
  cacheThread: (thread) => get().cacheThreads([thread]),
  cacheThreads: (list) =>
    set((state) => {
      const cachedThreads = new Map(state.cachedThreads);
      for (const thread of list) cachedThreads.set(thread.id, thread);
      return { cachedThreads };
    }),
  showRowNote: (id, note) => {
    set((state) => ({ rowNotes: new Map(state.rowNotes).set(id, note) }));
    setTimeout(() => {
      set((state) => {
        // A later action on the same row has its own note and its own timer
        if (state.rowNotes.get(id) !== note) return {};
        const rowNotes = new Map(state.rowNotes);
        rowNotes.delete(id);
        return { rowNotes };
      });
    }, ROW_NOTE_MS);
  },
  beginThreadRemoval: (ids, note) => {
    // A row already on its way out keeps the note and the timer it has
    const leaving = get().removingThreadIds;
    const list = (Array.isArray(ids) ? ids : [ids]).filter((id) => !leaving.has(id));
    if (list.length === 0) return;

    set((state) => {
      const rowNotes = new Map(state.rowNotes);
      for (const id of list) {
        if (note) rowNotes.set(id, note);
        else rowNotes.delete(id);
      }
      return { removingThreadIds: new Set([...state.removingThreadIds, ...list]), rowNotes };
    });

    // The note is information and stays up either way; a plain fade is only
    // motion, and reduced motion means there is none to wait for
    const delay = note ? ROW_NOTE_MS : useUIStore.getState().reduceMotion ? 0 : THREAD_EXIT_MS;
    const exit = {};
    for (const id of list) exits.set(id, exit);
    setTimeout(() => {
      const gone = list.filter((id) => exits.get(id) === exit);
      for (const id of gone) exits.delete(id);
      useThreadStore.getState().removeThreads(gone);
      set((state) => {
        const removing = new Set(state.removingThreadIds);
        const rowNotes = new Map(state.rowNotes);
        for (const id of gone) {
          removing.delete(id);
          rowNotes.delete(id);
        }
        return { removingThreadIds: removing, rowNotes };
      });
    }, delay);
  },
  cancelThreadRemoval: (ids) => {
    for (const id of ids) exits.delete(id);
    set((state) => {
      const removing = new Set(state.removingThreadIds);
      const rowNotes = new Map(state.rowNotes);
      for (const id of ids) {
        removing.delete(id);
        rowNotes.delete(id);
      }
      return { removingThreadIds: removing, rowNotes };
    });
  },
  removeThread: (id) => get().removeThreads([id]),
  removeThreads: (ids) =>
    set((state) => {
      const idsSet = new Set(ids);
      const threadMap = new Map(state.threadMap);
      for (const id of ids) threadMap.delete(id);
      const next = new Set(state.selectedThreadIds);
      for (const id of ids) next.delete(id);
      const hits = state.searchThreadIds;
      return {
        // A search shows its own rows, so they have to leave it as well
        searchThreadIds: hits && ids.some((id) => hits.has(id))
          ? new Set([...hits].filter((id) => !idsSet.has(id)))
          : hits,
        threads: state.threads.filter((t) => !idsSet.has(t.id)),
        threadMap,
        selectedThreadId: state.selectedThreadId && idsSet.has(state.selectedThreadId) ? null : state.selectedThreadId,
        selectedThreadIds: next,
      };
    }),
  setSearch: (query, threadIds, searchMatches = new Map(), searchIncomplete = false) =>
    set({ searchQuery: query, searchThreadIds: threadIds, searchMatches, searchIncomplete }),
  clearSearch: () =>
    set({ searchQuery: "", searchThreadIds: null, searchMatches: new Map(), searchIncomplete: false }),
  setSearchScope: (searchScope) => set({ searchScope }),
  setFocusThreadIdOnSearchClear: (id) => set({ focusThreadIdOnSearchClear: id }),
}));
