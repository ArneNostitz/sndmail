import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock dependencies needed for the hook to mount and dispatch events.
// The hook reads store state and calls navigate/emailActions — only mock
// what's needed for the three event-dispatch tests below.
const uiState = {
  inboxViewMode: "unified",
  settingsOpen: false,
  readingPanePosition: "right",
  toggleSidebar: vi.fn(),
  toggleSettings: vi.fn(() => {
    uiState.settingsOpen = !uiState.settingsOpen;
  }),
};
vi.mock("@/stores/uiStore", () => ({
  useUIStore: { getState: () => uiState },
}));
const row = (id: string) => ({ id, accountId: `acc-${id}`, isStarred: false });
const threadState = {
  threads: [] as ReturnType<typeof row>[],
  visibleThreadIds: [] as string[],
  threadMap: new Map<string, ReturnType<typeof row>>(),
  cachedThreads: new Map<string, ReturnType<typeof row>>(),
  searchThreadIds: null,
  selectedThreadIds: new Set(),
  removeThread: vi.fn(),
  removeThreads: vi.fn(),
  updateThread: vi.fn(),
  clearMultiSelect: vi.fn(),
  selectAll: vi.fn(),
  selectAllFromHere: vi.fn(),
  extendSelection: vi.fn(),
};
vi.mock("@/stores/threadStore", () => ({
  useThreadStore: { getState: () => threadState },
}));
const composerState = {
  isOpen: false,
  openComposer: vi.fn(),
  closeComposer: vi.fn(),
};
const defaultKeyMap: Record<string, string[]> = {
  "app.askInbox": ["i"],
  "app.commandPalette": ["Ctrl+Shift+P"],
  "app.search": ["Ctrl+K"],
  "app.toggleSidebar": ["Ctrl+Shift+E"],
  "app.settings": ["Ctrl+,"],
  "app.help": ["?"],
  "action.selectAll": ["Ctrl+A"],
  "action.archive": ["e"],
  "action.delete": ["#", "Backspace"],
  "action.summarizeThread": ["z"],
  "nav.escape": ["Escape"],
  "action.star": ["s"],
  "nav.msgNext": ["ArrowDown"],
  "nav.msgPrev": ["ArrowUp"],
  "action.selectNext": ["Shift+ArrowDown"],
  "action.selectPrev": ["Shift+ArrowUp"],
};
let shortcutKeyMap = { ...defaultKeyMap };
vi.mock("@/stores/composerStore", () => ({
  useComposerStore: { getState: () => composerState },
}));
vi.mock("@/stores/accountStore", () => ({
  useAccountStore: { getState: () => ({ activeAccountId: null }) },
}));
vi.mock("@/stores/shortcutStore", () => ({
  useShortcutStore: {
    getState: () => ({
      keyMap: shortcutKeyMap,
    }),
  },
}));
vi.mock("@/stores/contextMenuStore", () => ({
  useContextMenuStore: { getState: () => ({ menuType: null, closeMenu: vi.fn() }) },
}));
const deletePeople = vi.hoisted(() => vi.fn());
vi.mock("@/services/deleteMail", async (original) => ({
  ...(await original<typeof import("@/services/deleteMail")>()),
  deletePeople,
}));
const route = vi.hoisted(() => ({ selected: null as string | null, people: false }));
vi.mock("@/router/navigate", () => ({
  navigateToLabel: vi.fn(),
  navigateToThread: vi.fn(),
  navigateBack: vi.fn(),
  getActiveLabel: () => "inbox",
  getSelectedThreadId: () => route.selected,
  isPeopleOpen: () => route.people,
  openPeople: () => (route.people ? ["sam@acme.com"] : []),
}));
vi.mock("@/services/emailActions", () => ({
  archiveThread: vi.fn(),
  trashThread: vi.fn(),
  permanentDeleteThread: vi.fn(),
  starThread: vi.fn(),
  spamThread: vi.fn(),
}));
vi.mock("@/services/db/threads", () => ({
  deleteThread: vi.fn(),
  pinThread: vi.fn(),
  unpinThread: vi.fn(),
  muteThread: vi.fn(),
  unmuteThread: vi.fn(),
}));
vi.mock("@/services/gmail/draftDeletion", () => ({ deleteDraftsForThread: vi.fn() }));
vi.mock("@/services/gmail/tokenManager", () => ({ getGmailClient: vi.fn() }));
vi.mock("@/services/db/messages", () => ({ getMessagesForThread: vi.fn() }));
vi.mock("@/components/email/MessageItem", () => ({ parseUnsubscribeUrl: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@/services/gmail/syncManager", () => ({ triggerSync: vi.fn() }));

import { renderHook } from "@testing-library/react";
import { useKeyboardShortcuts } from "./useKeyboardShortcuts";
import { SUMMARIZE_THREAD_EVENT } from "./useThreadSummary";
import { navigateBack, navigateToThread } from "@/router/navigate";
import { starThread } from "@/services/emailActions";

describe("useKeyboardShortcuts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    uiState.settingsOpen = false;
    composerState.isOpen = false;
    shortcutKeyMap = { ...defaultKeyMap };
  });

  it("does not act on the conversation a people thread covers", () => {
    const listener = vi.fn();
    window.addEventListener(SUMMARIZE_THREAD_EVENT, listener);
    route.selected = "t1";
    route.people = true;
    try {
      const { unmount } = renderHook(() => useKeyboardShortcuts());
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", bubbles: true }));
      expect(listener).not.toHaveBeenCalled();
      route.people = false;
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", bubbles: true }));
      expect(listener).toHaveBeenCalled();
      unmount();
    } finally {
      route.selected = null;
      route.people = false;
      window.removeEventListener(SUMMARIZE_THREAD_EVENT, listener);
    }
  });

  it("deletes the person when a people thread is open, with replies on offer for ⌥", () => {
    route.selected = "t1";
    route.people = true;
    try {
      renderHook(() => useKeyboardShortcuts());
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
      expect(deletePeople).toHaveBeenLastCalledWith(["sam@acme.com"], { offerReplies: false });
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", altKey: true, bubbles: true }));
      expect(deletePeople).toHaveBeenLastCalledWith(["sam@acme.com"], { offerReplies: true });
    } finally {
      route.selected = null;
      route.people = false;
    }
  });

  it("closes a people thread on Escape even with no conversation under it", () => {
    route.people = true;
    try {
      renderHook(() => useKeyboardShortcuts());
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(navigateBack).toHaveBeenCalled();
    } finally {
      route.people = false;
    }
  });

  it("dispatches sndmail-toggle-ask-inbox when 'i' is pressed", () => {
    renderHook(() => useKeyboardShortcuts());

    const listener = vi.fn();
    window.addEventListener("sndmail-toggle-ask-inbox", listener);

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "i", bubbles: true }),
    );

    expect(listener).toHaveBeenCalledTimes(1);

    window.removeEventListener("sndmail-toggle-ask-inbox", listener);
  });

  it("dispatches an action rebound to Cmd+Shift+letter", () => {
    shortcutKeyMap = { ...defaultKeyMap, "app.askInbox": ["Cmd+Shift+I"] };
    renderHook(() => useKeyboardShortcuts());

    const listener = vi.fn();
    window.addEventListener("sndmail-toggle-ask-inbox", listener);

    window.dispatchEvent(new KeyboardEvent("keydown", {
      key: "i",
      metaKey: true,
      shiftKey: true,
      bubbles: true,
    }));

    expect(listener).toHaveBeenCalledTimes(1);
    window.removeEventListener("sndmail-toggle-ask-inbox", listener);
  });

  it("opens the command palette on Cmd+Shift+P", () => {
    renderHook(() => useKeyboardShortcuts());
    const listener = vi.fn();
    window.addEventListener("sndmail-toggle-command-palette", listener);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "p", metaKey: true, shiftKey: true, bubbles: true }));
    expect(listener).toHaveBeenCalledTimes(1);
    window.removeEventListener("sndmail-toggle-command-palette", listener);
  });

  describe("search shortcut", () => {
    let input: HTMLInputElement;
    beforeEach(() => {
      input = document.createElement("input");
      input.setAttribute("aria-label", "Search mail");
      document.body.append(input);
    });
    afterEach(() => input.remove());
    const pressCmdK = () =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));

    it("focuses the search field on Cmd+K", () => {
      renderHook(() => useKeyboardShortcuts());
      pressCmdK();
      expect(document.activeElement).toBe(input);
    });

    it("follows a rebinding", () => {
      shortcutKeyMap = { ...defaultKeyMap, "app.search": ["Cmd+J"] };
      renderHook(() => useKeyboardShortcuts());
      pressCmdK();
      expect(document.activeElement).not.toBe(input);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", metaKey: true, bubbles: true }));
      expect(document.activeElement).toBe(input);
    });

    it("leaves the keyboard with an open composer", () => {
      composerState.isOpen = true;
      renderHook(() => useKeyboardShortcuts());
      pressCmdK();
      expect(document.activeElement).not.toBe(input);
    });
  });

  it("dispatches an action rebound to an Alt combination", () => {
    shortcutKeyMap = { ...defaultKeyMap, "app.askInbox": ["Alt+I"] };
    renderHook(() => useKeyboardShortcuts());

    const listener = vi.fn();
    window.addEventListener("sndmail-toggle-ask-inbox", listener);

    window.dispatchEvent(new KeyboardEvent("keydown", {
      key: "i",
      altKey: true,
      bubbles: true,
    }));

    expect(listener).toHaveBeenCalledTimes(1);
    window.removeEventListener("sndmail-toggle-ask-inbox", listener);
  });

  it("dispatches sndmail-toggle-shortcuts-help when '?' is pressed", () => {
    renderHook(() => useKeyboardShortcuts());

    const listener = vi.fn();
    window.addEventListener("sndmail-toggle-shortcuts-help", listener);

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "?", shiftKey: true, bubbles: true }),
    );

    expect(listener).toHaveBeenCalledTimes(1);

    window.removeEventListener("sndmail-toggle-shortcuts-help", listener);
  });

  it("toggles the settings dialog on Ctrl+,", () => {
    renderHook(() => useKeyboardShortcuts());

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: ",", ctrlKey: true, bubbles: true }),
    );

    expect(uiState.toggleSettings).toHaveBeenCalledTimes(1);
    expect(uiState.settingsOpen).toBe(true);
  });

  it("toggles the settings dialog on Cmd+, (meta key)", () => {
    renderHook(() => useKeyboardShortcuts());

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: ",", metaKey: true, bubbles: true }),
    );

    expect(uiState.toggleSettings).toHaveBeenCalledTimes(1);
  });

  it("closes the settings dialog when the binding is pressed again", () => {
    uiState.settingsOpen = true;
    renderHook(() => useKeyboardShortcuts());

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: ",", metaKey: true, bubbles: true }),
    );

    expect(uiState.toggleSettings).toHaveBeenCalledTimes(1);
    expect(uiState.settingsOpen).toBe(false);
  });

  it("suppresses mail shortcuts while the settings dialog is open", () => {
    uiState.settingsOpen = true;
    renderHook(() => useKeyboardShortcuts());

    const listener = vi.fn();
    window.addEventListener("sndmail-toggle-ask-inbox", listener);

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "i", bubbles: true }),
    );

    expect(listener).not.toHaveBeenCalled();

    window.removeEventListener("sndmail-toggle-ask-inbox", listener);
  });

  it("asks the open reading pane to summarize on 'z'", () => {
    renderHook(() => useKeyboardShortcuts());

    const listener = vi.fn();
    window.addEventListener("sndmail-summarize-thread", listener);

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", bubbles: true }),
    );

    expect(listener).toHaveBeenCalledTimes(1);

    window.removeEventListener("sndmail-summarize-thread", listener);
  });

  it("selects every thread on Ctrl+A in the mail list", () => {
    renderHook(() => useKeyboardShortcuts());

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }),
    );

    expect(threadState.selectAll).toHaveBeenCalledTimes(1);
  });

  it("leaves Ctrl+A alone while the composer is open", () => {
    // The message being written is what "select all" means there — this once
    // selected every thread behind the composer instead
    composerState.isOpen = true;
    renderHook(() => useKeyboardShortcuts());

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", metaKey: true, bubbles: true }),
    );

    expect(threadState.selectAll).not.toHaveBeenCalled();
  });

  it("leaves Ctrl+A alone while typing in an input", () => {
    renderHook(() => useKeyboardShortcuts());

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", metaKey: true, bubbles: true }),
    );

    expect(threadState.selectAll).not.toHaveBeenCalled();
    input.remove();
  });

  it("suppresses mail shortcuts while the composer is open", () => {
    composerState.isOpen = true;
    renderHook(() => useKeyboardShortcuts());

    const listener = vi.fn();
    window.addEventListener("sndmail-toggle-ask-inbox", listener);

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "i", bubbles: true }),
    );

    expect(listener).not.toHaveBeenCalled();

    window.removeEventListener("sndmail-toggle-ask-inbox", listener);
  });

  it("still closes the composer on Escape", () => {
    composerState.isOpen = true;
    renderHook(() => useKeyboardShortcuts());

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );

    expect(composerState.closeComposer).toHaveBeenCalledTimes(1);
  });

  describe("in a search or a filtered list", () => {
    beforeEach(() => {
      // The mailbox page behind the search shares one mail with the results
      threadState.threads = ["inbox-1", "hit-2", "inbox-3"].map(row);
      threadState.threadMap = new Map(threadState.threads.map((t) => [t.id, t]));
      threadState.cachedThreads = new Map(["hit-1", "hit-2", "hit-3"].map((id) => [id, row(id)]));
      threadState.visibleThreadIds = ["hit-1", "hit-2", "hit-3"];
    });
    afterEach(() => {
      threadState.threads = [];
      threadState.threadMap = new Map();
      threadState.cachedThreads = new Map();
      threadState.visibleThreadIds = [];
      route.selected = null;
    });

    const press = (key: string) => {
      renderHook(() => useKeyboardShortcuts());
      window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    };

    it.each([
      ["ArrowDown", "hit-2", "hit-3"],
      ["ArrowUp", "hit-2", "hit-1"],
      ["ArrowDown", "hit-3", "hit-3"],
      ["ArrowDown", "inbox-1", "hit-1"],
    ])("%s from %s opens %s", (key, from, to) => {
      route.selected = from;
      press(key);
      expect(navigateToThread).toHaveBeenCalledWith(to);
    });

    it("acts on a hit through the mailbox it belongs to", () => {
      route.selected = "hit-3";
      press("s");
      expect(starThread).toHaveBeenCalledWith("acc-hit-3", "hit-3", [], true);
    });
  });

  describe("several keys and presets", () => {
    const press = (key: string, init: KeyboardEventInit = {}, target: EventTarget = window) =>
      target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));

    it("runs an action from each of its keys", () => {
      shortcutKeyMap = { "action.compose": ["c", "Ctrl+N"] };
      renderHook(() => useKeyboardShortcuts());
      press("c");
      press("n", { metaKey: true });
      expect(composerState.openComposer).toHaveBeenCalledTimes(2);
    });

    it("runs a two-key shortcut with any first key", () => {
      shortcutKeyMap = { "action.selectAll": ["* then a"] };
      renderHook(() => useKeyboardShortcuts());
      press("a");
      expect(threadState.selectAll).not.toHaveBeenCalled();
      press("*", { shiftKey: true });
      press("a");
      expect(threadState.selectAll).toHaveBeenCalledTimes(1);
    });

    it("does not close the composer on a letter that also means back", () => {
      shortcutKeyMap = { "nav.escape": ["Escape", "u"] };
      composerState.isOpen = true;
      renderHook(() => useKeyboardShortcuts());
      press("u");
      expect(composerState.closeComposer).not.toHaveBeenCalled();
      press("Escape");
      expect(composerState.closeComposer).toHaveBeenCalledTimes(1);
    });

    it("lets a capital letter be typed when it is an app shortcut", () => {
      shortcutKeyMap = { "app.toggleSidebar": ["Shift+S"] };
      renderHook(() => useKeyboardShortcuts());
      const input = document.body.appendChild(document.createElement("input"));
      press("S", { shiftKey: true }, input);
      expect(uiState.toggleSidebar).not.toHaveBeenCalled();
      press("S", { shiftKey: true });
      expect(uiState.toggleSidebar).toHaveBeenCalledTimes(1);
      input.remove();
    });

    it("leaves Enter to a focused button", () => {
      shortcutKeyMap = { "action.compose": ["Enter"] };
      renderHook(() => useKeyboardShortcuts());
      const button = document.body.appendChild(document.createElement("button"));
      press("Enter", {}, button);
      expect(composerState.openComposer).not.toHaveBeenCalled();
      button.remove();
    });
  });

  it("moves the end of the selection with Shift+arrow", () => {
    renderHook(() => useKeyboardShortcuts());

    for (const key of ["ArrowDown", "ArrowUp"]) {
      window.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey: true, bubbles: true }));
    }

    expect(threadState.extendSelection.mock.calls).toEqual([[1], [-1]]);
  });
});
