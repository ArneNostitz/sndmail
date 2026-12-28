import { memo, useMemo } from "react";
import { useDraggable } from "@dnd-kit/core";
import type { Thread } from "@/stores/threadStore";
import { useThreadStore } from "@/stores/threadStore";
import { useUIStore } from "@/stores/uiStore";
import { useActiveLabel } from "@/hooks/useRouteNavigation";
import { formatThreadListDate } from "@/utils/date";
import { useTimeFormat } from "@/hooks/useTimeFormat";
import { Archive, Ban, Clock, FolderInput, Trash2, Paperclip, Star, Check, Pin, BellRing, VolumeX, CheckSquare, Reply } from "lucide-react";
import { SenderAvatar } from "./SenderAvatar";
import type { DragData } from "@/components/dnd/DndProvider";
import { useLabelStore, userLabelsOf } from "@/stores/labelStore";
import { LabelChips } from "@/components/labels/LabelChips";
import { useAccountStore } from "@/stores/accountStore";
import { accountColor } from "@/constants/accountColors";
import { threadFolder, type ThreadFolderId } from "@/utils/threadFolder";
import { HighlightedText } from "@/components/search/HighlightedText";
import { Tooltip } from "@/components/ui/Tooltip";
import type { RowNote, RowNoteKind } from "@/utils/rowNote";

// A search result names where it lives. Trash and Spam shout: acting on a
// hit there is not the same as acting on one in the inbox.
const FOLDER_COLORS: Partial<Record<ThreadFolderId, string>> = {
  trash: "bg-bg-tertiary text-text-secondary",
  spam: "bg-bg-tertiary text-text-secondary",
  drafts: "bg-bg-tertiary text-text-secondary",
};

const CATEGORY_COLORS: Record<string, string> = {
  Updates: "bg-bg-tertiary text-text-secondary",
  Promotions: "bg-bg-tertiary text-text-secondary",
  Social: "bg-bg-tertiary text-text-secondary",
  Newsletters: "bg-bg-tertiary text-text-secondary",
};

const NOTE_ICONS: Record<RowNoteKind, typeof Archive> = {
  archive: Archive,
  trash: Trash2,
  delete: Trash2,
  spam: Ban,
  move: FolderInput,
  snooze: Clock,
};

/** Covers the row with what is happening to the mail; the row shows through. */
function RowNoteBadge({ note }: { note: RowNote }) {
  const Icon = NOTE_ICONS[note.kind];
  const harsh = note.kind === "trash" || note.kind === "delete" || note.kind === "spam";
  return (
    <span data-testid="row-note" className="row-note absolute inset-0 flex items-center justify-center rounded-lg">
      <span
        className={`flex max-w-[90%] items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium text-white shadow-sm ${
          harsh ? "bg-red-600" : "bg-accent"
        }`}
      >
        <Icon size={13} className="shrink-0" />
        <span className="truncate">{note.text}</span>
      </span>
    </span>
  );
}

interface ThreadCardProps {
  thread: Thread;
  isSelected: boolean;
  onClick: (thread: Thread) => void;
  onContextMenu?: (e: React.MouseEvent, threadId: string) => void;
  category?: string;
  showCategoryBadge?: boolean;
  hasFollowUp?: boolean;
  hasTask?: boolean;
  /** Tag the row with the folder it is in — for search hits, which can come from anywhere */
  showFolder?: boolean;
  /** Excerpt centered on the message-body match, instead of the thread's latest snippet. */
  searchExcerpt?: string | null;
  highlightTerms?: readonly string[];
}

export const ThreadCard = memo(function ThreadCard({ thread, isSelected, onClick, onContextMenu, category, showCategoryBadge, hasFollowUp, hasTask, showFolder, searchExcerpt, highlightTerms }: ThreadCardProps) {
  const isMultiSelected = useThreadStore((s) => s.selectedThreadIds.has(thread.id));
  const isRemoving = useThreadStore((s) => s.removingThreadIds.has(thread.id));
  const note = useThreadStore((s) => s.rowNotes.get(thread.id));
  const hasMultiSelect = useThreadStore((s) => s.selectedThreadIds.size > 0);
  const toggleThreadSelection = useThreadStore((s) => s.toggleThreadSelection);
  const selectThreadRange = useThreadStore((s) => s.selectThreadRange);
  const activeLabel = useActiveLabel();
  const emailDensity = useUIStore((s) => s.emailDensity);
  const accounts = useAccountStore((s) => s.accounts);
  const receivedAccountIndex = accounts.findIndex((account) => account.id === thread.accountId);
  const receivedAccount = receivedAccountIndex < 0 ? null : accounts[receivedAccountIndex]!;
  const receivedAccountColor = receivedAccount
    ? accountColor(receivedAccount.color, receivedAccountIndex)
    : null;
  // Repaint when the 12/24-hour preference changes
  useTimeFormat();
  const isSpam = thread.labelIds.includes("SPAM");
  const labelsByAccount = useLabelStore((s) => s.labelsByAccount);
  // The label being looked at is on every row, so it says nothing here
  const labels = useMemo(
    () => userLabelsOf(labelsByAccount, thread.accountId, thread.labelIds).filter((l) => l.id !== activeLabel),
    [labelsByAccount, thread.accountId, thread.labelIds, activeLabel],
  );
  const folder = useMemo(() => {
    if (!showFolder) return null;
    const resolved = threadFolder(thread.labelIds);
    // The label chips already answer where it is, and "Archive" inside All
    // Mail says no more than the view itself
    if (resolved.id === "archive" && (labels.length > 0 || activeLabel === "all")) return null;
    // Inbox is the expected location. The pill exists to call out mail that
    // lives somewhere else (Archive, Sent, etc.).
    return resolved.id === "inbox" ? null : resolved;
  }, [showFolder, labels, thread.labelIds, activeLabel]);

  // Read selectedThreadIds lazily for drag — avoids subscribing all cards to the Set reference
  const dragData: DragData = useMemo(() => ({
    threadIds: hasMultiSelect && isMultiSelected
      ? [...useThreadStore.getState().selectedThreadIds]
      : [thread.id],
    sourceLabel: activeLabel,
  }), [hasMultiSelect, isMultiSelected, thread.id, activeLabel]);

  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `thread-${thread.id}`,
    data: dragData,
  });

  // Once rows are ticked the ticks say what an action will hit, so a mail that
  // is merely open must not look like one of them
  const isHighlighted = hasMultiSelect ? isMultiSelected : isSelected;

  const handleClick = (e: React.MouseEvent) => {
    if (e.shiftKey) {
      e.preventDefault();
      selectThreadRange(thread.id);
    } else if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      toggleThreadSelection(thread.id);
    } else {
      // Opening another mail drops the selection by itself, but clicking the
      // one that is already open does not navigate
      if (hasMultiSelect) useThreadStore.getState().clearMultiSelect();
      onClick(thread);
    }
  };

  const handleContextMenu = onContextMenu
    ? (e: React.MouseEvent) => onContextMenu(e, thread.id)
    : undefined;

  return (
    <button
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
      aria-label={`${thread.isRead ? "" : "Unread "}email from ${thread.fromName ?? thread.fromAddress ?? "Unknown"}: ${thread.subject ?? "(No subject)"}`}
      aria-selected={isHighlighted}
      className={`relative mx-1.5 my-0.5 w-[calc(100%-0.75rem)] rounded-lg px-2.5 text-left transition-colors duration-150 ${
        isRemoving ? (note ? "thread-exit-noted " : "thread-exit ") : ""
      }${
        emailDensity === "compact" ? "py-1.5" : emailDensity === "spacious" ? "py-2.5" : "py-2"
      } ${
        isDragging
          ? "opacity-50"
          : isHighlighted
            ? "bg-bg-tertiary"
            : "bg-bg-primary hover:bg-bg-hover"
      } ${isSpam ? "bg-red-500/8 dark:bg-red-500/10" : ""}`}
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {isMultiSelected ? (
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-bg-tertiary text-xs font-medium text-text-secondary">
              <Check size={emailDensity === "compact" ? 14 : 16} />
            </div>
          ) : (
            <Tooltip content={<span>{thread.fromName || thread.fromAddress || "Unknown sender"}{thread.fromAddress && thread.fromName ? <><br />{thread.fromAddress}</> : null}</span>}>
              <span className="inline-flex shrink-0">
                <SenderAvatar
                  email={thread.fromAddress}
                  name={thread.fromName}
                  className="w-7 h-7 text-xs"
                />
              </span>
            </Tooltip>
          )}
          <Tooltip content={<span>{thread.fromName || thread.fromAddress || "Unknown sender"}{thread.fromAddress && thread.fromName ? <><br />{thread.fromAddress}</> : null}</span>}>
          <span className={`truncate text-[0.8125rem] ${thread.isRead ? "text-text-secondary" : "font-semibold text-text-primary"}`}>
            {!thread.isRead && <span aria-hidden="true" className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-sky-500 align-middle" />}
            <HighlightedText
              text={thread.fromName ?? thread.fromAddress ?? "Unknown"}
              terms={highlightTerms}
            />
          </span>
          </Tooltip>
        </div>
        <span className="flex shrink-0 items-center gap-1.5">
          {folder && (
            <Tooltip content={`In ${folder.name}`}>
              <span
                data-testid="thread-folder"
                className={`max-w-24 truncate whitespace-nowrap rounded-full px-1.5 text-[0.625rem] leading-normal ${FOLDER_COLORS[folder.id] ?? "bg-bg-tertiary text-text-secondary"}`}
              >
                {folder.name}
              </span>
            </Tooltip>
          )}
          <span className="whitespace-nowrap text-xs text-text-tertiary">
            {formatThreadListDate(thread.lastMessageAt)}
          </span>
          {thread.lastFromMe && (
            <Tooltip content="You replied">
              <span data-testid="thread-reply-indicator" aria-label="You replied" className="flex shrink-0 text-text-tertiary">
                <Reply size={13} />
              </span>
            </Tooltip>
          )}
          {receivedAccount && receivedAccountColor && (
            <Tooltip content={<span>{receivedAccount.displayName || receivedAccount.email}<br />{receivedAccount.email}</span>}>
              <span
                className="flex h-4 w-4 shrink-0 items-center justify-center overflow-hidden rounded-full text-[0.5rem] font-semibold text-white"
                style={{ backgroundColor: receivedAccountColor.hex }}
                aria-label={`Received by ${receivedAccount.displayName || receivedAccount.email}`}
              >
                {receivedAccount.avatarUrl ? (
                  <img src={receivedAccount.avatarUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  (receivedAccount.displayName || receivedAccount.email).charAt(0).toUpperCase()
                )}
              </span>
            </Tooltip>
          )}
        </span>
      </div>

      {/* Subject and preview use the full row width below the sender line. */}
      <div className={`mt-1 flex items-center gap-1.5 text-[0.8125rem] ${thread.isRead ? "text-text-secondary" : "text-text-primary"}`}>
        <span className="min-w-0 flex-1 truncate">
          <HighlightedText
            text={thread.subject ?? "(No subject)"}
            terms={highlightTerms}
          />
        </span>
        <LabelChips labels={labels} max={2} />
      </div>

      {/* Snippet + indicators */}
      <div className={`mt-0.5 flex items-center gap-1.5 ${emailDensity === "compact" ? "hidden" : ""}`}>
        <span className="flex-1 truncate text-[0.6875rem] text-text-tertiary">
          {/* Who spoke last — a thread waiting on them reads differently
              from one waiting on you */}
          {activeLabel !== "inbox" && searchExcerpt == null && thread.lastFromMe && (
            <Tooltip content="You sent the last message">
              <span className="mr-1 rounded px-1 py-px align-baseline font-medium text-text-secondary bg-bg-tertiary">
                me:
              </span>
            </Tooltip>
          )}
          <HighlightedText
            text={searchExcerpt ?? thread.snippet}
            terms={highlightTerms}
          />
        </span>
        {showCategoryBadge && category && category !== "Primary" && CATEGORY_COLORS[category] && (
          <span className={`shrink-0 rounded-full px-1.5 text-[0.625rem] leading-normal ${CATEGORY_COLORS[category]}`}>
            {category}
          </span>
        )}
        {hasFollowUp && (
          <Tooltip content="Follow-up reminder set"><span className="shrink-0 text-text-tertiary">
            <BellRing size={12} />
          </span></Tooltip>
        )}
        {hasTask && (
          <Tooltip content="Has an open task"><span className="shrink-0 text-text-tertiary">
            <CheckSquare size={12} />
          </span></Tooltip>
        )}
        {thread.isMuted && (
          <Tooltip content="Muted"><span className="shrink-0 text-text-tertiary">
            <VolumeX size={12} />
          </span></Tooltip>
        )}
        {thread.isPinned && (
          <Tooltip content="Pinned"><span className="shrink-0 text-text-tertiary">
            <Pin size={12} className="fill-current" />
          </span></Tooltip>
        )}
        {thread.hasAttachments && (
          <Tooltip content="Has attachments"><span className="shrink-0 text-text-tertiary">
            <Paperclip size={12} />
          </span></Tooltip>
        )}
        {thread.isStarred && (
          <Tooltip content="Starred"><span className="star-animate shrink-0 text-text-tertiary">
            <Star size={12} className="fill-current" />
          </span></Tooltip>
        )}
        {thread.messageCount > 1 && (
          <span className="shrink-0 rounded-full bg-bg-tertiary px-1.5 text-xs text-text-tertiary">
            {thread.messageCount}
          </span>
        )}
      </div>

      {note && <RowNoteBadge note={note} />}
    </button>
  );
});
