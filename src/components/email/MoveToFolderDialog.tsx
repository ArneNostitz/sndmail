import { useState, useRef, useCallback, useMemo } from "react";
import { CSSTransition } from "react-transition-group";
import { sharedLabels, useLabelStore } from "@/stores/labelStore";
import { useAccountStore } from "@/stores/accountStore";
import { useThreadStore } from "@/stores/threadStore";
import { findThread } from "@/stores/threadLookup";
import { useActiveLabel } from "@/hooks/useRouteNavigation";
import {
  archiveThread,
  trashThread,
  spamThread,
  addThreadLabel,
  removeThreadLabel,
  moveThread,
} from "@/services/emailActions";
import {
  Inbox,
  Archive,
  Trash2,
  Ban,
  Search,
  Tag,
  Folder,
} from "lucide-react";

interface MoveToFolderDialogProps {
  isOpen: boolean;
  threadIds: string[];
  onClose: () => void;
}

interface Destination {
  id: string;
  label: string;
  icon: typeof Inbox;
  type: "system" | "label";
  /** A label's id in each mailbox it exists in */
  ids?: Record<string, string>;
}

/** Maps a sidebar view name onto the destination id that means "here". */
const VIEW_TO_DESTINATION: Record<string, string> = {
  inbox: "INBOX",
  trash: "TRASH",
  spam: "SPAM",
};

const SYSTEM_DESTINATIONS: Destination[] = [
  { id: "INBOX", label: "Inbox", icon: Inbox, type: "system" },
  { id: "__archive__", label: "Archive", icon: Archive, type: "system" },
  { id: "TRASH", label: "Trash", icon: Trash2, type: "system" },
  { id: "SPAM", label: "Spam", icon: Ban, type: "system" },
];

export function MoveToFolderDialog({
  isOpen,
  threadIds,
  onClose,
}: MoveToFolderDialogProps) {
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const labelsByAccount = useLabelStore((s) => s.labelsByAccount);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const accounts = useAccountStore((s) => s.accounts);
  const activeLabel = useActiveLabel();
  /** The destination id that corresponds to the view currently on screen. */
  const activeLabelId = VIEW_TO_DESTINATION[activeLabel] ?? activeLabel;

  // Build the full destination list: system destinations + user labels
  const destinations = useMemo(() => {
    // The threads' own mailboxes, not the sidebar's: a label id is only valid
    // in the mailbox it came from, and names another label anywhere else
    const store = useThreadStore.getState();
    const accountIds = threadIds.flatMap((id) => findThread(store, id)?.accountId ?? activeAccountId ?? []);
    const userLabels: Destination[] = sharedLabels(labelsByAccount, accountIds).map((l) => ({
      id: Object.values(l.ids)[0]!,
      ids: l.ids,
      label: l.name,
      icon: Tag,
      type: "label" as const,
    }));
    return [...SYSTEM_DESTINATIONS, ...userLabels];
  }, [labelsByAccount, threadIds, activeAccountId]);

  // Filter destinations by search query
  const filtered = useMemo(() => {
    if (!query.trim()) return destinations;
    const q = query.toLowerCase();
    return destinations.filter((d) => d.label.toLowerCase().includes(q));
  }, [destinations, query]);

  const handleSelect = useCallback(
    async (dest: Destination) => {
      if (threadIds.length === 0) return;
      onClose();

      const store = useThreadStore.getState();
      const accountsById = new Map(accounts.map((a) => [a.id, a]));

      // A moved thread leaves the current view unless it is being moved into it.
      // Fade the rows out straight away rather than waiting for the round trip:
      // the add/remove-label pair below has no optimistic step of its own, which
      // is what made a Gmail move feel like it hung.
      const staysInView = dest.id === activeLabelId;
      if (!staysInView) {
        store.beginThreadRemoval(threadIds);
      }

      for (const threadId of threadIds) {
        // The unified list can hold threads from several mailboxes
        const thread = findThread(store, threadId);
        const threadAccountId = thread?.accountId ?? activeAccountId;
        if (!threadAccountId) continue;
        const threadIsImap = accountsById.get(threadAccountId)?.provider === "imap";

        if (dest.id === "__archive__") {
          await archiveThread(threadAccountId, threadId, []);
        } else if (dest.id === "TRASH") {
          await trashThread(threadAccountId, threadId, []);
        } else if (dest.id === "SPAM") {
          await spamThread(threadAccountId, threadId, [], true);
        } else if (dest.id === "INBOX") {
          if (threadIsImap) {
            await moveThread(threadAccountId, threadId, [], "INBOX");
          } else {
            // Gmail: add INBOX label (un-archive)
            await addThreadLabel(threadAccountId, threadId, "INBOX");
          }
        } else if (dest.type === "label") {
          if (threadIsImap) {
            // IMAP: move to folder. The label's id is the folder path for IMAP accounts.
            await moveThread(threadAccountId, threadId, [], dest.ids?.[threadAccountId] ?? dest.id);
          } else {
            // Gmail: add destination label + remove from current location (archive)
            await addThreadLabel(threadAccountId, threadId, dest.ids?.[threadAccountId] ?? dest.id);
            // Remove INBOX to complete the "move" semantics
            if (thread?.labelIds.includes("INBOX")) {
              await removeThreadLabel(threadAccountId, threadId, "INBOX");
            }
          }
        }
      }

      // Only reload when the rows stayed put — otherwise the optimistic removal
      // above already reflects the result, and reloading would reset the list.
      if (staysInView) {
        window.dispatchEvent(new Event("sndmail-sync-done"));
      }
    },
    [activeAccountId, accounts, activeLabelId, threadIds, onClose],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIdx((prev) => {
          const next = Math.min(prev + 1, filtered.length - 1);
          scrollToIndex(next);
          return next;
        });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIdx((prev) => {
          const next = Math.max(prev - 1, 0);
          scrollToIndex(next);
          return next;
        });
      } else if (e.key === "Enter") {
        e.preventDefault();
        const dest = filtered[selectedIdx];
        if (dest) {
          handleSelect(dest);
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    },
    [filtered, selectedIdx, handleSelect, onClose],
  );

  const scrollToIndex = (index: number) => {
    const list = listRef.current;
    if (!list) return;
    const item = list.children[index] as HTMLElement | undefined;
    item?.scrollIntoView?.({ block: "nearest" });
  };

  // Reset state when dialog opens/closes
  const handleEntered = () => {
    setQuery("");
    setSelectedIdx(0);
    inputRef.current?.focus();
  };

  return (
    <CSSTransition
      in={isOpen}
      timeout={150}
      classNames="modal"
      unmountOnExit
      nodeRef={overlayRef}
      onEntered={handleEntered}
    >
      <div
        ref={overlayRef}
        className="fixed inset-0 z-50 flex items-start justify-center pt-[20vh]"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="glass-backdrop absolute inset-0" />
        <div
          className="relative bg-bg-primary border border-border-primary rounded-lg glass-modal w-full max-w-md overflow-hidden"
          onKeyDown={handleKeyDown}
        >
          {/* Search input */}
          <div className="flex items-center gap-2 px-3 py-2.5 border-b border-border-secondary">
            <Search size={16} className="text-text-tertiary shrink-0" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setSelectedIdx(0);
              }}
              placeholder="Move to..."
              className="flex-1 bg-transparent text-sm text-text-primary placeholder:text-text-tertiary outline-none"
              autoFocus
            />
          </div>

          {/* Destination list */}
          <div
            ref={listRef}
            className="max-h-64 overflow-y-auto py-1"
            role="listbox"
          >
            {filtered.length === 0 && (
              <div className="px-3 py-4 text-center text-xs text-text-tertiary">
                No matching folders or labels
              </div>
            )}
            {filtered.map((dest, idx) => {
              const Icon = dest.type === "system" ? dest.icon : Folder;
              const isSelected = idx === selectedIdx;
              return (
                <button
                  key={dest.id}
                  role="option"
                  aria-selected={isSelected}
                  className={`flex items-center gap-2.5 w-full px-3 py-1.5 text-sm text-left cursor-pointer transition-colors ${
                    isSelected
                      ? "bg-bg-selected text-text-primary"
                      : "text-text-secondary hover:bg-bg-hover"
                  }`}
                  onClick={() => handleSelect(dest)}
                  onMouseEnter={() => setSelectedIdx(idx)}
                >
                  <Icon
                    size={15}
                    className={
                      dest.type === "system"
                        ? "text-text-tertiary"
                        : "text-accent"
                    }
                  />
                  <span className="truncate">{dest.label}</span>
                  {dest.type === "system" && (
                    <span className="ml-auto text-[10px] text-text-tertiary uppercase tracking-wider">
                      System
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Footer hint */}
          <div className="flex items-center gap-3 px-3 py-1.5 border-t border-border-secondary text-[10px] text-text-tertiary">
            <span>
              <kbd className="px-1 py-0.5 rounded bg-bg-tertiary text-text-tertiary">
                ↑↓
              </kbd>{" "}
              navigate
            </span>
            <span>
              <kbd className="px-1 py-0.5 rounded bg-bg-tertiary text-text-tertiary">
                ↵
              </kbd>{" "}
              select
            </span>
            <span>
              <kbd className="px-1 py-0.5 rounded bg-bg-tertiary text-text-tertiary">
                esc
              </kbd>{" "}
              close
            </span>
          </div>
        </div>
      </div>
    </CSSTransition>
  );
}
