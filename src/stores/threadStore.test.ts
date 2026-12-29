import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { ARCHIVE_NOTE, TRASH_NOTE } from "@/utils/rowNote";
import { ROW_NOTE_MS, useThreadStore, type Thread } from "./threadStore";

const mockThread: Thread = {
  id: "thread-1",
  accountId: "acc-1",
  subject: "Test Subject",
  snippet: "This is a test...",
  lastMessageAt: 1700000000,
  messageCount: 3,
  isRead: false,
  isStarred: false,
  isPinned: false,
  isMuted: false,
  hasAttachments: false,
  labelIds: ["INBOX"],
  fromName: "John Doe",
  fromAddress: "john@example.com",
};

const mockThread2: Thread = {
  id: "thread-2",
  accountId: "acc-1",
  subject: "Another Thread",
  snippet: "Another preview...",
  lastMessageAt: 1700001000,
  messageCount: 1,
  isRead: true,
  isStarred: true,
  isPinned: false,
  isMuted: false,
  hasAttachments: true,
  labelIds: ["INBOX", "STARRED"],
  fromName: "Jane Smith",
  fromAddress: "jane@example.com",
};

describe("threadStore", () => {
  beforeEach(() => {
    useThreadStore.setState({
      threads: [],
      threadMap: new Map(),
      selectedThreadId: null,
      selectedThreadIds: new Set(),
      visibleThreadIds: [],
      isLoading: false,
    });
  });

  it("should start with empty threads", () => {
    const state = useThreadStore.getState();
    expect(state.threads).toHaveLength(0);
    expect(state.selectedThreadId).toBeNull();
    expect(state.isLoading).toBe(false);
  });

  it("should set threads", () => {
    useThreadStore.getState().setThreads([mockThread, mockThread2]);
    expect(useThreadStore.getState().threads).toHaveLength(2);
  });

  it("should select a thread", () => {
    useThreadStore.getState().setThreads([mockThread]);
    useThreadStore.getState().selectThread("thread-1");
    expect(useThreadStore.getState().selectedThreadId).toBe("thread-1");
  });

  it("should deselect a thread", () => {
    useThreadStore.getState().selectThread("thread-1");
    useThreadStore.getState().selectThread(null);
    expect(useThreadStore.getState().selectedThreadId).toBeNull();
  });

  it("should set loading state", () => {
    useThreadStore.getState().setLoading(true);
    expect(useThreadStore.getState().isLoading).toBe(true);
  });

  it("should select all threads", () => {
    useThreadStore.getState().setThreads([mockThread, mockThread2]);
    useThreadStore.getState().setVisibleThreadIds(["thread-1", "thread-2"]);
    useThreadStore.getState().selectAll();
    const state = useThreadStore.getState();
    expect(state.selectedThreadIds.size).toBe(2);
    expect(state.selectedThreadIds.has("thread-1")).toBe(true);
    expect(state.selectedThreadIds.has("thread-2")).toBe(true);
  });

  it("should select all threads from the selected thread onward", () => {
    const mockThread3: Thread = {
      ...mockThread,
      id: "thread-3",
      subject: "Third Thread",
    };
    useThreadStore.getState().setThreads([mockThread, mockThread2, mockThread3]);
    useThreadStore.getState().setVisibleThreadIds(["thread-1", "thread-2", "thread-3"]);
    useThreadStore.getState().selectThread("thread-2");
    useThreadStore.getState().selectAllFromHere();
    const state = useThreadStore.getState();
    // Should select thread-2 and thread-3 (from index 1 onward)
    expect(state.selectedThreadIds.size).toBe(2);
    expect(state.selectedThreadIds.has("thread-2")).toBe(true);
    expect(state.selectedThreadIds.has("thread-3")).toBe(true);
    expect(state.selectedThreadIds.has("thread-1")).toBe(false);
  });

  it("should select all from beginning when no thread is selected", () => {
    useThreadStore.getState().setThreads([mockThread, mockThread2]);
    useThreadStore.getState().setVisibleThreadIds(["thread-1", "thread-2"]);
    useThreadStore.getState().selectAllFromHere();
    const state = useThreadStore.getState();
    expect(state.selectedThreadIds.size).toBe(2);
  });

  it("should merge selectAllFromHere with existing selection", () => {
    const mockThread3: Thread = {
      ...mockThread,
      id: "thread-3",
      subject: "Third Thread",
    };
    useThreadStore.getState().setThreads([mockThread, mockThread2, mockThread3]);
    useThreadStore.getState().setVisibleThreadIds(["thread-1", "thread-2", "thread-3"]);
    // Select thread-2 as the current thread
    useThreadStore.getState().selectThread("thread-2");
    // Manually add thread-1 to multi-select (after selectThread since it clears multiselect)
    useThreadStore.getState().toggleThreadSelection("thread-1");
    // Now selectAllFromHere should merge with the existing selection
    useThreadStore.getState().selectAllFromHere();
    const state = useThreadStore.getState();
    // Should have thread-1 (from toggle) + thread-2, thread-3 (from selectAllFromHere)
    expect(state.selectedThreadIds.size).toBe(3);
  });

  describe("selection follows the visible rows", () => {
    it("selects only what is on screen, not the loaded page behind it", () => {
      // A search shows three hits while the inbox page stays loaded underneath
      useThreadStore.getState().setThreads([mockThread, mockThread2]);
      useThreadStore.getState().setVisibleThreadIds(["thread-2"]);
      useThreadStore.getState().selectAll();
      const state = useThreadStore.getState();
      expect([...state.selectedThreadIds]).toEqual(["thread-2"]);
    });

    it("selects nothing when no rows are on screen", () => {
      useThreadStore.getState().setThreads([mockThread, mockThread2]);
      useThreadStore.getState().setVisibleThreadIds([]);
      useThreadStore.getState().selectAll();
      expect(useThreadStore.getState().selectedThreadIds.size).toBe(0);
    });

    it("drops selected threads that leave the visible list", () => {
      useThreadStore.getState().setThreads([mockThread, mockThread2]);
      useThreadStore.getState().setVisibleThreadIds(["thread-1", "thread-2"]);
      useThreadStore.getState().selectAll();
      // Searching narrows the list; the hidden thread must leave the selection
      useThreadStore.getState().setVisibleThreadIds(["thread-1"]);
      expect([...useThreadStore.getState().selectedThreadIds]).toEqual(["thread-1"]);
    });

    it("ranges over the visible order", () => {
      useThreadStore.getState().setThreads([mockThread, mockThread2]);
      useThreadStore.getState().setVisibleThreadIds(["thread-2", "thread-1"]);
      useThreadStore.getState().selectThread("thread-2");
      useThreadStore.getState().selectThreadRange("thread-1");
      expect(useThreadStore.getState().selectedThreadIds.size).toBe(2);
    });

    it("ignores a range anchored outside the visible list", () => {
      useThreadStore.getState().setThreads([mockThread, mockThread2]);
      useThreadStore.getState().setVisibleThreadIds(["thread-1"]);
      useThreadStore.getState().selectThread("thread-2");
      useThreadStore.getState().selectThreadRange("thread-1");
      expect(useThreadStore.getState().selectedThreadIds.size).toBe(0);
    });
  });

  describe("picking rows with the keyboard and Cmd+click", () => {
    const store = () => useThreadStore.getState();
    const picked = () => [...store().selectedThreadIds].sort();
    beforeEach(() => {
      store().setVisibleThreadIds(["a", "b", "c", "d", "e"]);
      store().selectThread("b");
    });

    it("extends from the open mail, and shrinks again on the way back", () => {
      store().extendSelection(1);
      store().extendSelection(1);
      expect(picked()).toEqual(["b", "c", "d"]);
      store().extendSelection(-1);
      expect(picked()).toEqual(["b", "c"]);
      store().extendSelection(-1);
      store().extendSelection(-1);
      expect(picked()).toEqual(["a", "b"]);
      expect(store().selectedThreadId).toBe("b");
    });

    it("stops at the ends of the list", () => {
      for (let i = 0; i < 9; i++) store().extendSelection(1);
      expect(picked()).toEqual(["b", "c", "d", "e"]);
    });

    it("starts at the first row when no mail is open, or the open one is not listed", () => {
      store().selectThread(null);
      store().extendSelection(1);
      expect(picked()).toEqual(["a"]);
      store().selectThread("elsewhere");
      store().extendSelection(1);
      expect(picked()).toEqual(["a"]);
      store().extendSelection(1);
      expect(picked()).toEqual(["a", "b"]);
    });

    it("passes over a row that is fading out", () => {
      useThreadStore.setState({ removingThreadIds: new Set(["c"]) });
      store().extendSelection(1);
      expect(picked()).toEqual(["b", "d"]);
      useThreadStore.setState({ removingThreadIds: new Set() });
    });

    it("Cmd+click adds and removes one row, counting the open mail as selected", () => {
      store().toggleThreadSelection("d");
      expect(picked()).toEqual(["b", "d"]);
      store().toggleThreadSelection("d");
      expect(picked()).toEqual(["b"]);
      store().toggleThreadSelection("d");
      store().toggleThreadSelection("b");
      expect(picked()).toEqual(["d"]);
    });

    it("keeps Cmd+clicked rows outside the range that Shift+arrow moves", () => {
      store().toggleThreadSelection("d");
      store().extendSelection(1);
      store().extendSelection(-1);
      expect(picked()).toEqual(["b", "d"]);
    });
  });

  describe("threadMap", () => {
    it("should build threadMap when setting threads", () => {
      useThreadStore.getState().setThreads([mockThread, mockThread2]);
      const { threadMap } = useThreadStore.getState();
      expect(threadMap.size).toBe(2);
      expect(threadMap.get("thread-1")).toBe(useThreadStore.getState().threads[0]);
      expect(threadMap.get("thread-2")).toBe(useThreadStore.getState().threads[1]);
    });

    it("should return undefined for non-existent thread in threadMap", () => {
      useThreadStore.getState().setThreads([mockThread]);
      expect(useThreadStore.getState().threadMap.get("non-existent")).toBeUndefined();
    });

    it("should update threadMap when updating a thread", () => {
      useThreadStore.getState().setThreads([mockThread, mockThread2]);
      useThreadStore.getState().updateThread("thread-1", { isRead: true });
      const { threadMap } = useThreadStore.getState();
      expect(threadMap.get("thread-1")?.isRead).toBe(true);
      expect(threadMap.get("thread-2")?.isRead).toBe(true); // was already true
    });

    it("should remove from threadMap when removing a thread", () => {
      useThreadStore.getState().setThreads([mockThread, mockThread2]);
      useThreadStore.getState().removeThread("thread-1");
      const { threadMap } = useThreadStore.getState();
      expect(threadMap.size).toBe(1);
      expect(threadMap.has("thread-1")).toBe(false);
      expect(threadMap.has("thread-2")).toBe(true);
    });

    it("should remove from threadMap when removing multiple threads", () => {
      const mockThread3: Thread = { ...mockThread, id: "thread-3" };
      useThreadStore.getState().setThreads([mockThread, mockThread2, mockThread3]);
      useThreadStore.getState().removeThreads(["thread-1", "thread-3"]);
      const { threadMap } = useThreadStore.getState();
      expect(threadMap.size).toBe(1);
      expect(threadMap.has("thread-2")).toBe(true);
    });

    it("should start with empty threadMap", () => {
      expect(useThreadStore.getState().threadMap.size).toBe(0);
    });
  });

  it("should update a specific thread", () => {
    useThreadStore.getState().setThreads([mockThread, mockThread2]);
    useThreadStore.getState().updateThread("thread-1", { isRead: true, isStarred: true });

    const updated = useThreadStore.getState().threads.find((t) => t.id === "thread-1");
    expect(updated?.isRead).toBe(true);
    expect(updated?.isStarred).toBe(true);
    expect(updated?.subject).toBe("Test Subject"); // unchanged

    // Other thread should be untouched
    const other = useThreadStore.getState().threads.find((t) => t.id === "thread-2");
    expect(other?.isRead).toBe(true); // was already true
  });
});


describe("threadStore - animated removal", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useThreadStore.setState({
      threads: [mockThread, { ...mockThread, id: "thread-2" }],
      threadMap: new Map(),
      removingThreadIds: new Set(),
      selectedThreadIds: new Set(),
      selectedThreadId: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("marks a thread as removing before dropping it", () => {
    useThreadStore.getState().beginThreadRemoval("thread-1");

    // Still present, so the row can animate out
    expect(useThreadStore.getState().removingThreadIds.has("thread-1")).toBe(true);
    expect(useThreadStore.getState().threads).toHaveLength(2);

    vi.runAllTimers();

    expect(useThreadStore.getState().threads).toHaveLength(1);
    expect(useThreadStore.getState().threads[0]!.id).toBe("thread-2");
    expect(useThreadStore.getState().removingThreadIds.has("thread-1")).toBe(false);
  });

  it("removes several threads at once", () => {
    useThreadStore.getState().beginThreadRemoval(["thread-1", "thread-2"]);
    expect(useThreadStore.getState().removingThreadIds.size).toBe(2);

    vi.runAllTimers();
    expect(useThreadStore.getState().threads).toHaveLength(0);
  });

  it("does nothing for an empty list", () => {
    useThreadStore.getState().beginThreadRemoval([]);
    vi.runAllTimers();
    expect(useThreadStore.getState().threads).toHaveLength(2);
  });

  it("holds a row with a note long enough to read it", () => {
    useThreadStore.getState().beginThreadRemoval("thread-1", ARCHIVE_NOTE);
    // A second action on the leaving row changes neither its note nor its time
    useThreadStore.getState().beginThreadRemoval("thread-1", TRASH_NOTE);

    vi.advanceTimersByTime(ROW_NOTE_MS - 1);
    expect(useThreadStore.getState().threads).toHaveLength(2);
    expect(useThreadStore.getState().rowNotes.get("thread-1")).toBe(ARCHIVE_NOTE);

    vi.advanceTimersByTime(1);
    expect(useThreadStore.getState().threads).toHaveLength(1);
    expect(useThreadStore.getState().rowNotes.size).toBe(0);
  });

  it("notes a row that stays without removing it", () => {
    useThreadStore.getState().showRowNote("thread-1", TRASH_NOTE);
    // The reload that brings the row's next email must not cut the note short
    useThreadStore.getState().setThreads([mockThread]);
    expect(useThreadStore.getState().rowNotes.get("thread-1")).toBe(TRASH_NOTE);
    vi.runAllTimers();
    expect(useThreadStore.getState().rowNotes.size).toBe(0);
    expect(useThreadStore.getState().threads).toHaveLength(1);
  });

  it("keeps a row whose removal was called off", () => {
    useThreadStore.getState().beginThreadRemoval("thread-1", ARCHIVE_NOTE);
    useThreadStore.getState().cancelThreadRemoval(["thread-1"]);
    expect(useThreadStore.getState().removingThreadIds.size).toBe(0);
    vi.runAllTimers();
    expect(useThreadStore.getState().threads).toHaveLength(2);
  });

  it("leaves rows on their way out of a new selection", () => {
    useThreadStore.setState({ visibleThreadIds: ["thread-1", "thread-2"] });
    useThreadStore.getState().beginThreadRemoval("thread-1", ARCHIVE_NOTE);
    useThreadStore.getState().selectAll();
    expect([...useThreadStore.getState().selectedThreadIds]).toEqual(["thread-2"]);
  });

  it("clears pending removals when the list is replaced", () => {
    useThreadStore.getState().beginThreadRemoval("thread-1");
    // A reload mid-animation must not leave a row stuck faded out
    useThreadStore.getState().setThreads([mockThread]);
    expect(useThreadStore.getState().removingThreadIds.size).toBe(0);
  });
});

describe("threadStore - search matches", () => {
  it("keeps backend-neutral match metadata and clears it with the query", () => {
    const matches = new Map([
      ["thread-1", { messageIds: new Set(["message-1"]), excerpt: "Matched line" }],
    ]);
    useThreadStore.getState().setSearch("matched", new Set(["thread-1"]), matches);
    expect(useThreadStore.getState().searchMatches).toBe(matches);

    useThreadStore.getState().clearSearch();
    expect(useThreadStore.getState().searchMatches.size).toBe(0);
    expect(useThreadStore.getState().searchThreadIds).toBeNull();
  });
});


describe("threadStore - detached thread cache", () => {
  beforeEach(() => {
    useThreadStore.setState({
      threads: [mockThread],
      threadMap: new Map([[mockThread.id, mockThread]]),
      cachedThreads: new Map(),
    });
  });

  it("caches a thread without adding it to the list", () => {
    const other = { ...mockThread, id: "other-thread" };
    useThreadStore.getState().cacheThread(other);

    // Browsing a contact's past conversations must not rearrange the mailbox
    expect(useThreadStore.getState().threads).toHaveLength(1);
    expect(useThreadStore.getState().threads[0]!.id).toBe("thread-1");
    expect(useThreadStore.getState().cachedThreads.get("other-thread")).toEqual(other);
  });

  it("survives a list reload", () => {
    const other = { ...mockThread, id: "other-thread" };
    useThreadStore.getState().cacheThread(other);
    // A sync-driven reload replaces threads and threadMap
    useThreadStore.getState().setThreads([mockThread]);

    expect(useThreadStore.getState().cachedThreads.get("other-thread")).toEqual(other);
  });

  it("keeps a cached search hit in step and drops it from the search once removed", () => {
    const hit = { ...mockThread, id: "hit", isRead: false };
    useThreadStore.getState().cacheThread(hit);
    useThreadStore.getState().setSearch("q", new Set(["hit", "thread-1"]));

    useThreadStore.getState().updateThread("hit", { isRead: true });
    expect(useThreadStore.getState().cachedThreads.get("hit")!.isRead).toBe(true);

    useThreadStore.getState().removeThread("hit");
    expect(useThreadStore.getState().searchThreadIds).toEqual(new Set(["thread-1"]));
  });
});
