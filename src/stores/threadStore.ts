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
  /**
   * Ids of the rows the list is actually showing, in display order.
   *
   * `threads` is the loaded page of the current label, which is NOT what the
   * user sees: search results come from elsewhere, and read filters, bundles
   * and held threads all remove rows. Every selection works off this list, so
   * "select all" can never reach a thread that is not on screen.
   */
  visibleThreadIds: string[];
  setVisibleThreadIds: (ids: string[]) => void;
  setThreads: (threads: Thread[]) => void;
  selectThread: (id: string | null) => void;
  toggleThreadSelection: (id: string) => void;
  selectThreadRange: (id: string) => void;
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
  ) => void;
  clearSearch: () => void;
  setSearchScope: (scope: string) => void;
  /**
   * When a search is cleared with a thread selected, this id tells the list
   * to load the page that contains it so the row stays in context.
   */
  focusThreadIdOnSearchClear: string | null;
  setFocusThreadIdOnSearchClear: (id: string | null) => void;
}

/** The removal each leaving row belongs to, so one can be called off */
const exits = new Map<string, object>();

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
  visibleThreadIds: [],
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
  setVisibleThreadIds: (ids) =>
    set((state) => {
      // A selection must never outlive the rows it was made on, or a later
      // bulk action would hit threads the user cannot see
      const visible = new Set(ids);
      const selectedThreadIds = new Set(
        [...state.selectedThreadIds].filter((id) => visible.has(id)),
      );
      return { visibleThreadIds: ids, selectedThreadIds };
    }),
  selectThread: (selectedThreadId) => set({ selectedThreadId, selectedThreadIds: new Set() }),
  toggleThreadSelection: (id) =>
    set((state) => {
      const next = new Set(state.selectedThreadIds);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return { selectedThreadIds: next };
    }),
  selectThreadRange: (id) => {
    const state = get();
    const visible = state.visibleThreadIds;
    // Find the anchor: last selected thread or the currently viewed thread
    const anchor = state.selectedThreadId ?? [...state.selectedThreadIds].pop();
    if (!anchor) {
      set({ selectedThreadIds: new Set([id]) });
      return;
    }
    const anchorIdx = visible.indexOf(anchor);
    const targetIdx = visible.indexOf(id);
    if (anchorIdx === -1 || targetIdx === -1) return;
    const start = Math.min(anchorIdx, targetIdx);
    const end = Math.max(anchorIdx, targetIdx);
    const rangeIds = visible.slice(start, end + 1).filter((v) => !state.removingThreadIds.has(v));
    set((s) => ({
      selectedThreadIds: new Set([...s.selectedThreadIds, ...rangeIds]),
    }));
  },
  clearMultiSelect: () => set({ selectedThreadIds: new Set() }),
  selectAll: () => {
    // Only what is on screen — in a search that is the hits, not the label
    // page sitting behind them
    const { visibleThreadIds, removingThreadIds } = get();
    set({ selectedThreadIds: new Set(visibleThreadIds.filter((id) => !removingThreadIds.has(id))) });
  },
  selectAllFromHere: () => {
    const { visibleThreadIds, selectedThreadId, removingThreadIds } = get();
    const idx = selectedThreadId ? visibleThreadIds.indexOf(selectedThreadId) : -1;
    const startIdx = idx === -1 ? 0 : idx;
    const ids = visibleThreadIds.slice(startIdx).filter((id) => !removingThreadIds.has(id));
    set((s) => ({
      selectedThreadIds: new Set([...s.selectedThreadIds, ...ids]),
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
      return { threads, threadMap };
    }),
  cacheThread: (thread) =>
    set((state) => {
      const cachedThreads = new Map(state.cachedThreads);
      cachedThreads.set(thread.id, thread);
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
  removeThread: (id) =>
    set((state) => {
      const threadMap = new Map(state.threadMap);
      threadMap.delete(id);
      const next = new Set(state.selectedThreadIds);
      next.delete(id);
      return {
        threads: state.threads.filter((t) => t.id !== id),
        threadMap,
        selectedThreadId: state.selectedThreadId === id ? null : state.selectedThreadId,
        selectedThreadIds: next,
      };
    }),
  removeThreads: (ids) =>
    set((state) => {
      const idsSet = new Set(ids);
      const threadMap = new Map(state.threadMap);
      for (const id of ids) threadMap.delete(id);
      const next = new Set(state.selectedThreadIds);
      for (const id of ids) next.delete(id);
      return {
        threads: state.threads.filter((t) => !idsSet.has(t.id)),
        threadMap,
        selectedThreadId: state.selectedThreadId && idsSet.has(state.selectedThreadId) ? null : state.selectedThreadId,
        selectedThreadIds: next,
      };
    }),
  setSearch: (query, threadIds, searchMatches = new Map()) =>
    set({ searchQuery: query, searchThreadIds: threadIds, searchMatches }),
  clearSearch: () =>
    set({ searchQuery: "", searchThreadIds: null, searchMatches: new Map() }),
  setSearchScope: (searchScope) => set({ searchScope }),
  setFocusThreadIdOnSearchClear: (id) => set({ focusThreadIdOnSearchClear: id }),
}));
