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
  selectedThreadIds: new Set(),
  removeThread: vi.fn(),
  removeThreads: vi.fn(),
  updateThread: vi.fn(),
  clearMultiSelect: vi.fn(),
  selectAll: vi.fn(),
  selectAllFromHere: vi.fn(),
};
vi.mock("@/stores/threadStore", () => ({
  useThreadStore: { getState: () => threadState },
}));
const routeState = { selectedId: null as string | null };
const composerState = {
  isOpen: false,
  openComposer: vi.fn(),
  closeComposer: vi.fn(),
};
const defaultKeyMap = {
  "app.askInbox": "i",
  "app.commandPalette": "/",
  "app.toggleSidebar": "Ctrl+Shift+E",
  "app.settings": "Ctrl+,",
  "app.help": "?",
  "action.selectAll": "Ctrl+A",
  "action.archive": "e",
  "action.summarizeThread": "z",
  "nav.escape": "Escape",
  "action.star": "s",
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
vi.mock("@/router/navigate", () => ({
  navigateToLabel: vi.fn(),
  navigateToThread: vi.fn(),
  navigateBack: vi.fn(),
  getActiveLabel: () => "inbox",
  getSelectedThreadId: () => routeState.selectedId,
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
import { navigateToThread } from "@/router/navigate";
import { starThread } from "@/services/emailActions";

describe("useKeyboardShortcuts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    uiState.settingsOpen = false;
    composerState.isOpen = false;
    shortcutKeyMap = { ...defaultKeyMap };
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
    shortcutKeyMap = { ...defaultKeyMap, "app.askInbox": "Cmd+Shift+I" };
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

  it("dispatches an action rebound to an Alt combination", () => {
    shortcutKeyMap = { ...defaultKeyMap, "app.askInbox": "Alt+I" };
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

  it("dispatches sndmail-toggle-command-palette when '/' is pressed", () => {
    renderHook(() => useKeyboardShortcuts());

    const listener = vi.fn();
    window.addEventListener("sndmail-toggle-command-palette", listener);

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "/", bubbles: true }),
    );

    expect(listener).toHaveBeenCalledTimes(1);

    window.removeEventListener("sndmail-toggle-command-palette", listener);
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
      routeState.selectedId = null;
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
      routeState.selectedId = from;
      press(key);
      expect(navigateToThread).toHaveBeenCalledWith(to);
    });

    it("acts on a hit through the mailbox it belongs to", () => {
      routeState.selectedId = "hit-3";
      press("s");
      expect(starThread).toHaveBeenCalledWith("acc-hit-3", "hit-3", [], true);
    });
  });
});
