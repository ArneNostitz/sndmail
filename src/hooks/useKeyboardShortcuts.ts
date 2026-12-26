import { useEffect, useRef } from "react";
import { useUIStore } from "@/stores/uiStore";
import { useThreadStore } from "@/stores/threadStore";
import { findThread, visibleThreads } from "@/stores/threadLookup";
import { useComposerStore } from "@/stores/composerStore";
import { useAccountStore } from "@/stores/accountStore";
import { useShortcutStore } from "@/stores/shortcutStore";
import type { KeyMap } from "@/constants/shortcuts";
import { bindingFromEvent, canonicalKey } from "@/utils/shortcutKeys";
import { useContextMenuStore } from "@/stores/contextMenuStore";
import { navigateToLabel, navigateToThread, navigateBack, getActiveLabel, getSelectedThreadId, isPeopleOpen, openPeople } from "@/router/navigate";
import { archiveThread, starThread, spamThread, runBulkAction, type BulkTarget } from "@/services/emailActions";
import { deleteConversations, deleteOneMessage, deletePeople } from "@/services/deleteMail";
import { pinThread as pinThreadDb, unpinThread as unpinThreadDb, muteThread as muteThreadDb, unmuteThread as unmuteThreadDb } from "@/services/db/threads";
import { getMessagesForThread } from "@/services/db/messages";
import { parseUnsubscribeUrl } from "@/components/email/MessageItem";
import { openUrl } from "@tauri-apps/plugin-opener";
import { refreshMail } from "@/services/refreshMail";
import { SUMMARIZE_THREAD_EVENT } from "@/hooks/useThreadSummary";
import { ARCHIVE_NOTE, SPAM_NOTE, moveNote } from "@/utils/rowNote";
import { undoLast, undoable } from "@/services/undo";

interface KeyIndex {
  /** Canonical binding -> action ID */
  actions: Map<string, string>;
  /** First keys of the two-key shortcuts */
  prefixes: Set<string>;
}

function buildKeyIndex(keyMap: KeyMap): KeyIndex {
  const actions = new Map<string, string>();
  const prefixes = new Set<string>();
  for (const [id, bindings] of Object.entries(keyMap)) {
    for (const binding of bindings) {
      const key = canonicalKey(binding);
      actions.set(key, id);
      const [first, second] = key.split(" then ");
      if (second) prefixes.add(first!);
    }
  }
  return { actions, prefixes };
}

// Cached to avoid rebuilding on every keypress
let cachedKeyMap: KeyMap | null = null;
let cachedIndex: KeyIndex | null = null;

function getKeyIndex(keyMap: KeyMap): KeyIndex {
  if (cachedKeyMap === keyMap && cachedIndex) return cachedIndex;
  cachedKeyMap = keyMap;
  cachedIndex = buildKeyIndex(keyMap);
  return cachedIndex;
}

/** Keys that never type anything, so they can work inside a text field. */
function typesNothing(binding: string): boolean {
  return /^(?:Control\+)?Ctrl\+|^F\d+$/.test(binding);
}

/**
 * Shortcuts that belong to the app rather than to the mail list — they still
 * run while a message is being typed, because none of them acts on the thread
 * behind the thing with the keyboard.
 */
function isAppLevelAction(actionId: string): boolean {
  return actionId.startsWith("app.");
}

/**
 * Global keyboard shortcuts handler (Superhuman-inspired).
 * Uses customizable key bindings from the shortcut store.
 */
export function useKeyboardShortcuts() {
  const pendingKeyRef = useRef<string | null>(null);
  const pendingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const handleKeyDown = async (e: KeyboardEvent) => {
      // Close context menu on Escape before any other handling
      if (e.key === "Escape" && useContextMenuStore.getState().menuType) {
        e.preventDefault();
        useContextMenuStore.getState().closeMenu();
        return;
      }

      const target = e.target as HTMLElement;
      const isInputFocused =
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable;

      const pressed = bindingFromEvent(e);
      if (!pressed) return;
      const { actions, prefixes } = getKeyIndex(useShortcutStore.getState().keyMap);
      let actionId = actions.get(pressed);

      // While the settings dialog is open, only its own toggle binding runs —
      // mail shortcuts (j/k/e/#/...) must not fire behind the overlay.
      if (useUIStore.getState().settingsOpen) {
        if (actionId === "app.settings") {
          e.preventDefault();
          useUIStore.getState().toggleSettings();
        }
        return;
      }

      const composerOpen = useComposerStore.getState().isOpen;

      // Whatever is being typed into owns the keyboard: `Ctrl+A` in the
      // composer means "select this message", and it used to select — and a
      // following Delete then trashed — every thread in the list behind it.
      // Only app-level shortcuts that type nothing (palette, settings,
      // sidebar) still run, plus closing the composer. That one is the Escape
      // key or a Ctrl combo: a preset may put "u" on it too, and "u" is a letter.
      if (composerOpen || isInputFocused) {
        const closesComposer =
          composerOpen && actionId === "nav.escape" && (e.key === "Escape" || typesNothing(pressed));
        const runs = closesComposer || (
          actionId !== undefined && isAppLevelAction(actionId) && typesNothing(pressed) &&
          // The composer sends its own message, and the search field is behind
          // it; focusing that would send the rest of the message there.
          !(composerOpen && (actionId === "app.search" || actionId === "app.send"))
        );
        if (!runs) return;
        e.preventDefault();
        await executeAction(actionId!);
        return;
      }

      // Second half of a two-key shortcut
      const prefix = pendingKeyRef.current;
      pendingKeyRef.current = null;
      if (pendingTimerRef.current) {
        clearTimeout(pendingTimerRef.current);
        pendingTimerRef.current = null;
      }
      const sequenceAction = prefix && actions.get(`${prefix} then ${pressed}`);
      if (sequenceAction) {
        e.preventDefault();
        await executeAction(sequenceAction);
        return;
      }

      // First half of one
      if (prefixes.has(pressed)) {
        pendingKeyRef.current = pressed;
        pendingTimerRef.current = setTimeout(() => {
          pendingKeyRef.current = null;
        }, 1000);
        return;
      }

      // Some keyboards need ⌥ to type "#", and ⌥ with a key like ⌫ that has no
      // shortcut of its own still means that key.
      if (!actionId && pressed.startsWith("Alt+") && !/^Alt\+(?:Shift\+)?[A-Z0-9]$/.test(pressed)) {
        actionId = actions.get(pressed.slice("Alt+".length));
      }

      // The composer's formatting keys mean nothing out here
      if (!actionId || actionId.startsWith("composer.")) return;

      // Enter and Space press the button that has the focus
      if (
        (pressed === "Enter" || pressed === "Space") &&
        target.closest?.("button, a, summary, select, [role=button], [role=menuitem]")
      ) return;

      // These step through the messages of a thread that fills the window,
      // which ThreadView does itself. Anywhere else they move along the list.
      if (actionId === "nav.msgNext" || actionId === "nav.msgPrev") {
        const paneOff = useUIStore.getState().readingPanePosition === "hidden";
        if (paneOff && getSelectedThreadId()) return;
        actionId = actionId === "nav.msgNext" ? "nav.next" : "nav.prev";
      }

      e.preventDefault();
      await executeAction(actionId, e.altKey);
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}

/** Actions that fall back to the open thread when nothing is ticked. */
const THREAD_ACTIONS = new Set([
  "action.reply", "action.replyAll", "action.forward", "action.archive", "action.delete",
  "action.star", "action.spam", "action.pin", "action.unsubscribe", "action.mute",
  "action.createTaskFromEmail", "action.summarizeThread", "action.moveToFolder",
]);

/**
 * The email picked inside the open conversation: clicked, tabbed to, or reached
 * with the arrow keys. Deleting then means that email, not all of them.
 */
function selectedMessage(): { accountId: string; threadId: string; messageId: string } | null {
  const el = document.activeElement?.closest<HTMLElement>("[data-message-id]")
    ?? document.querySelector<HTMLElement>("[data-message-id][data-focused=true]");
  const { messageId, threadId, accountId } = el?.dataset ?? {};
  return messageId && threadId && accountId ? { accountId, threadId, messageId } : null;
}

async function executeAction(actionId: string, altKey = false): Promise<void> {
  // The rows on screen. The loaded mailbox page is a different list while a
  // search or a filter is on, and stepping through it opened mails that were
  // not among the results.
  const threads = visibleThreads(useThreadStore.getState());
  const threadById = (id: string | null) =>
    id ? findThread(useThreadStore.getState(), id) : undefined;
  const selectedId = getSelectedThreadId();
  // With no single email picked in it, deleting in a people thread means the
  // person. Rows ticked in the list go first, like for every other action.
  if (
    actionId === "action.delete" && isPeopleOpen() && (altKey || !selectedMessage()) &&
    useThreadStore.getState().selectedThreadIds.size === 0
  ) {
    await deletePeople(openPeople(), { offerReplies: altKey });
    return;
  }
  // A people thread covers the selected conversation. Acting on what is no
  // longer on screen would archive or trash a mail the user is not looking at;
  // rows ticked in the list are still in plain sight.
  if (
    isPeopleOpen() && THREAD_ACTIONS.has(actionId) &&
    // One email picked in the people thread is on screen, and goes alone
    actionId !== "action.delete" &&
    useThreadStore.getState().selectedThreadIds.size === 0
  ) return;
  const currentIdx = threads.findIndex((t) => t.id === selectedId);
  // In the unified list the selected thread may belong to a different mailbox
  // than the sidebar's — act on the thread's own account.
  const activeAccountId =
    threadById(selectedId)?.accountId ??
    useAccountStore.getState().activeAccountId;
  // A multi-selection in the unified list can span mailboxes, so each thread
  // has to be acted on through its own account.
  const accountFor = (threadId: string): string | null =>
    threadById(threadId)?.accountId ?? activeAccountId;
  const targetsFor = (ids: Iterable<string>): BulkTarget[] => {
    const targets: BulkTarget[] = [];
    for (const threadId of ids) {
      const accountId = accountFor(threadId);
      if (accountId) targets.push({ accountId, threadId });
    }
    return targets;
  };

  // A row still saying "Archiving" is on its way out; the arrows pass over it
  const stays = (t: { id: string }) => !useThreadStore.getState().removingThreadIds?.has(t.id);

  switch (actionId) {
    case "nav.next": {
      const next = threads.slice(currentIdx + 1).find(stays) ?? threads[currentIdx];
      if (next) navigateToThread(next.id);
      break;
    }
    case "nav.prev": {
      const prev = currentIdx < 0 ? threads.find(stays) : threads.slice(0, currentIdx).reverse().find(stays) ?? threads[currentIdx];
      if (prev) navigateToThread(prev.id);
      break;
    }
    case "nav.open": {
      if (!selectedId && threads[0]) {
        navigateToThread(threads[0].id);
      }
      break;
    }
    case "nav.goInbox":
      navigateToLabel("inbox");
      break;
    case "nav.goStarred":
      navigateToLabel("starred");
      break;
    case "nav.goSent":
      navigateToLabel("sent");
      break;
    case "nav.goDrafts":
      navigateToLabel("drafts");
      break;
    case "nav.goPrimary":
      if (useUIStore.getState().inboxViewMode === "split") {
        navigateToLabel("inbox", { category: "Primary" });
      }
      break;
    case "nav.goUpdates":
      if (useUIStore.getState().inboxViewMode === "split") {
        navigateToLabel("inbox", { category: "Updates" });
      }
      break;
    case "nav.goPromotions":
      if (useUIStore.getState().inboxViewMode === "split") {
        navigateToLabel("inbox", { category: "Promotions" });
      }
      break;
    case "nav.goSocial":
      if (useUIStore.getState().inboxViewMode === "split") {
        navigateToLabel("inbox", { category: "Social" });
      }
      break;
    case "nav.goNewsletters":
      if (useUIStore.getState().inboxViewMode === "split") {
        navigateToLabel("inbox", { category: "Newsletters" });
      }
      break;
    case "app.settings":
      useUIStore.getState().toggleSettings();
      break;
    case "nav.goTasks":
      navigateToLabel("tasks");
      break;
    case "nav.goAttachments":
      navigateToLabel("attachments");
      break;
    case "nav.goTop": {
      if (threads[0]) {
        navigateToThread(threads[0].id);
      }
      break;
    }
    case "nav.escape": {
      if (useComposerStore.getState().isOpen) {
        useComposerStore.getState().closeComposer();
      } else if (useThreadStore.getState().searchThreadIds !== null) {
        const keepSelectedId = getSelectedThreadId();
        if (keepSelectedId) {
          useThreadStore.getState().setFocusThreadIdOnSearchClear(keepSelectedId);
        }
        useThreadStore.getState().clearSearch();
        document.querySelector<HTMLInputElement>('input[aria-label="Search mail"]')?.blur();
      } else if (useThreadStore.getState().selectedThreadIds.size > 0) {
        useThreadStore.getState().clearMultiSelect();
      } else if (selectedId || isPeopleOpen()) {
        navigateBack();
      }
      break;
    }
    case "action.compose":
      useComposerStore.getState().openComposer();
      break;
    case "action.reply": {
      if (selectedId) {
        const replyMode = useUIStore.getState().defaultReplyMode;
        window.dispatchEvent(new CustomEvent("sndmail-inline-reply", { detail: { mode: replyMode } }));
      }
      break;
    }
    case "action.replyAll":
      if (selectedId) {
        window.dispatchEvent(new CustomEvent("sndmail-inline-reply", { detail: { mode: "replyAll" } }));
      }
      break;
    case "action.forward":
      if (selectedId) {
        window.dispatchEvent(new CustomEvent("sndmail-inline-reply", { detail: { mode: "forward" } }));
      }
      break;
    case "action.archive": {
      const multiIds = useThreadStore.getState().selectedThreadIds;
      if (multiIds.size > 0 && activeAccountId) {
        const targets = targetsFor(multiIds);
        useThreadStore.getState().clearMultiSelect();
        const undo = undoable(ARCHIVE_NOTE, targets.length);
        await runBulkAction(
          targets,
          ({ accountId, threadId }) => archiveThread(accountId, threadId, [], undo),
          { removes: ARCHIVE_NOTE },
        );
      } else if (selectedId && activeAccountId) {
        await archiveThread(activeAccountId, selectedId, [], undoable(ARCHIVE_NOTE));
      }
      break;
    }
    case "action.undo":
      await undoLast();
      break;
    case "action.delete": {
      const multiDeleteIds = useThreadStore.getState().selectedThreadIds;
      const message = multiDeleteIds.size === 0 && !altKey ? selectedMessage() : null;
      if (message) {
        await deleteOneMessage(message.accountId, message.threadId, message.messageId);
      } else if (multiDeleteIds.size > 0 && activeAccountId) {
        await deleteConversations(targetsFor(multiDeleteIds), { whole: altKey });
      } else if (selectedId && activeAccountId) {
        await deleteConversations(targetsFor([selectedId]), { whole: altKey });
      }
      break;
    }
    case "action.star": {
      if (selectedId && activeAccountId) {
        const thread = threadById(selectedId);
        if (thread) {
          await starThread(activeAccountId, selectedId, [], !thread.isStarred);
        }
      }
      break;
    }
    case "action.spam": {
      const isSpamView = getActiveLabel() === "spam";
      const multiSpamIds = useThreadStore.getState().selectedThreadIds;
      const undo = undoable(isSpamView ? moveNote("INBOX") : SPAM_NOTE, multiSpamIds.size || 1);
      if (multiSpamIds.size > 0 && activeAccountId) {
        const ids = [...multiSpamIds];
        for (const id of ids) {
          const acc = accountFor(id);
          if (acc) await spamThread(acc, id, [], !isSpamView, undo);
        }
      } else if (selectedId && activeAccountId) {
        await spamThread(activeAccountId, selectedId, [], !isSpamView, undo);
      }
      break;
    }
    case "action.pin": {
      if (selectedId && activeAccountId) {
        const thread = threadById(selectedId);
        if (thread) {
          const newPinned = !thread.isPinned;
          useThreadStore.getState().updateThread(selectedId, { isPinned: newPinned });
          try {
            if (newPinned) {
              await pinThreadDb(activeAccountId, selectedId);
            } else {
              await unpinThreadDb(activeAccountId, selectedId);
            }
          } catch (err) {
            console.error("Pin failed:", err);
            useThreadStore.getState().updateThread(selectedId, { isPinned: !newPinned });
          }
        }
      }
      break;
    }
    case "action.selectNext":
    case "action.selectPrev": {
      // With the reading pane off, an open thread covers the list
      if (selectedId && useUIStore.getState().readingPanePosition === "hidden") break;
      useThreadStore.getState().extendSelection(actionId === "action.selectNext" ? 1 : -1);
      break;
    }
    case "action.selectAll": {
      useThreadStore.getState().selectAll();
      break;
    }
    case "action.selectFromHere": {
      useThreadStore.getState().selectAllFromHere();
      break;
    }
    case "action.unsubscribe": {
      if (selectedId && activeAccountId) {
        try {
          const msgs = await getMessagesForThread(activeAccountId, selectedId);
          const unsubMsg = msgs.find((m) => m.list_unsubscribe);
          if (unsubMsg) {
            const url = parseUnsubscribeUrl(unsubMsg.list_unsubscribe!);
            if (url) {
              await openUrl(url);
              await archiveThread(activeAccountId, selectedId, []);
            }
          }
        } catch (err) {
          console.error("Unsubscribe failed:", err);
        }
      }
      break;
    }
    case "action.mute": {
      const multiMuteIds = useThreadStore.getState().selectedThreadIds;
      if (multiMuteIds.size > 0 && activeAccountId) {
        const ids = [...multiMuteIds];
        for (const id of ids) {
          const acc = accountFor(id);
          if (!acc) continue;
          const t = threadById(id);
          if (t?.isMuted) {
            await unmuteThreadDb(acc, id);
            useThreadStore.getState().updateThread(id, { isMuted: false });
          } else {
            await muteThreadDb(acc, id);
            await archiveThread(acc, id, []);
          }
        }
      } else if (selectedId && activeAccountId) {
        const thread = threadById(selectedId);
        if (thread) {
          if (thread.isMuted) {
            await unmuteThreadDb(activeAccountId, selectedId);
            useThreadStore.getState().updateThread(selectedId, { isMuted: false });
          } else {
            await muteThreadDb(activeAccountId, selectedId);
            await archiveThread(activeAccountId, selectedId, []);
          }
        }
      }
      break;
    }
    case "action.createTaskFromEmail": {
      if (selectedId) {
        window.dispatchEvent(new CustomEvent("sndmail-extract-task", { detail: { threadId: selectedId } }));
      }
      break;
    }
    case "action.summarizeThread": {
      // The open reading pane owns summarisation and answers this event; with
      // no thread open there is nothing to summarise.
      window.dispatchEvent(new Event(SUMMARIZE_THREAD_EVENT));
      break;
    }
    case "action.moveToFolder": {
      const multiMoveIds = useThreadStore.getState().selectedThreadIds;
      const moveThreadIds = multiMoveIds.size > 0 ? [...multiMoveIds] : selectedId ? [selectedId] : [];
      if (moveThreadIds.length > 0) {
        window.dispatchEvent(new CustomEvent("sndmail-move-to-folder", { detail: { threadIds: moveThreadIds } }));
      }
      break;
    }
    case "action.label": {
      const multiIds = useThreadStore.getState().selectedThreadIds;
      const threadIds = multiIds.size > 0 ? [...multiIds] : selectedId ? [selectedId] : [];
      if (threadIds.length > 0) {
        window.dispatchEvent(new CustomEvent("sndmail-label-threads", { detail: { threadIds } }));
      }
      break;
    }
    case "app.commandPalette":
      window.dispatchEvent(new Event("sndmail-toggle-command-palette"));
      break;
    case "app.search": {
      const input = document.querySelector<HTMLInputElement>('input[aria-label="Search mail"]');
      input?.focus();
      input?.select();
      break;
    }
    case "app.toggleSidebar":
      useUIStore.getState().toggleSidebar();
      break;
    case "app.askInbox":
      window.dispatchEvent(new Event("sndmail-toggle-ask-inbox"));
      break;
    case "app.help":
      window.dispatchEvent(new Event("sndmail-toggle-shortcuts-help"));
      break;
    case "app.syncFolder": {
      // The unified list shows every mailbox, so refresh all of them
      refreshMail();
      break;
    }
  }
}
