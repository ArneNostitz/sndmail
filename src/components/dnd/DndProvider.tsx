import { useState, type ReactNode } from "react";
import {
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  DragOverlay,
  type DragStartEvent,
  type DragEndEvent,
} from "@dnd-kit/core";
import { useThreadStore } from "@/stores/threadStore";
import { findThread } from "@/stores/threadLookup";
import { useAccountStore } from "@/stores/accountStore";
import { useLabelStore } from "@/stores/labelStore";
import { moveNote } from "@/utils/rowNote";
import { undoable, type UndoGroup } from "@/services/undo";
import { reportError } from "@/stores/toastStore";
import {
  addThreadLabel,
  removeThreadLabel,
  moveImapThread,
  spamThread,
  starThread,
  trashThread,
  type ActionResult,
} from "@/services/emailActions";

// Map sidebar IDs to Gmail label IDs (same as EmailList)
const LABEL_MAP: Record<string, string> = {
  inbox: "INBOX",
  starred: "STARRED",
  sent: "SENT",
  drafts: "DRAFT",
  trash: "TRASH",
  spam: "SPAM",
  snoozed: "SNOOZED",
  all: "",
};

export interface DragData {
  threadIds: string[];
  sourceLabel: string;
}

/**
 * Determine which Gmail labels to add/remove when moving threads between labels.
 * Returns null if no change should be made (same label, or invalid).
 */
export function resolveLabelChange(
  targetSidebarId: string,
  sourceLabel: string,
): { addLabelIds: string[]; removeLabelIds: string[] } | null {
  const targetGmailId = LABEL_MAP[targetSidebarId] ?? targetSidebarId;
  const sourceGmailId = LABEL_MAP[sourceLabel] ?? sourceLabel;

  // No-op if same label
  if (targetGmailId === sourceGmailId) return null;

  // Snoozing needs a time, which a drop cannot give
  if (targetGmailId === "SNOOZED") return null;

  // Dragging to trash: add TRASH, remove source (if specific)
  if (targetGmailId === "TRASH") {
    const removeLabelIds = sourceGmailId && sourceGmailId !== "" ? [sourceGmailId] : [];
    return { addLabelIds: ["TRASH"], removeLabelIds };
  }

  // Dragging from "all mail": only add target (don't remove anything)
  if (sourceLabel === "all" || sourceGmailId === "") {
    if (!targetGmailId) return null;
    return { addLabelIds: [targetGmailId], removeLabelIds: [] };
  }

  // Normal case: add target, remove source
  if (!targetGmailId) return null;
  return { addLabelIds: [targetGmailId], removeLabelIds: [sourceGmailId] };
}

/** IMAP has folders instead of labels, so a drop is a move or a flag. */
function dropOnImap(accountId: string, threadId: string, labelId: string, undo: UndoGroup): Promise<ActionResult> {
  switch (labelId) {
    case "TRASH":
      return trashThread(accountId, threadId, [], undo);
    case "SPAM":
      return spamThread(accountId, threadId, [], true, undo);
    case "STARRED":
      return starThread(accountId, threadId, [], true);
    default:
      return moveImapThread(accountId, threadId, [], labelId, undefined, undo);
  }
}

interface DndProviderProps {
  children: ReactNode;
}

export function DndProvider({ children }: DndProviderProps) {
  const [dragData, setDragData] = useState<DragData | null>(null);
  const beginThreadRemoval = useThreadStore((s) => s.beginThreadRemoval);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 8 },
    }),
  );

  const handleDragStart = (event: DragStartEvent) => {
    const data = event.active.data.current as DragData | undefined;
    if (data) {
      setDragData(data);
    }
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const { over } = event;
    setDragData(null);

    if (!over || !dragData || !activeAccountId) return;

    const targetLabel = over.id as string;
    const change = resolveLabelChange(targetLabel, dragData.sourceLabel);
    if (!change) return;

    // The sidebar's labels belong to one mailbox. In another, the same id is
    // nothing, or a different label.
    if (!(targetLabel in LABEL_MAP)) {
      const store = useThreadStore.getState();
      if (dragData.threadIds.some((id) => (findThread(store, id)?.accountId ?? activeAccountId) !== activeAccountId)) {
        reportError("That label belongs to another account", "Press l to use the labels of the email's own account.");
        return;
      }
    }

    // Refusals are reported by the actions themselves; those rows stay
    const moved: string[] = [];
    const target = change.addLabelIds[0];
    if (!target) return;
    const note = moveNote(target, useLabelStore.getState().labels);
    const undo = undoable(note, dragData.threadIds.length);
    try {
      const store = useThreadStore.getState();
      const { accounts } = useAccountStore.getState();
      for (const threadId of dragData.threadIds) {
        const accountId = findThread(store, threadId)?.accountId ?? activeAccountId;
        const results: ActionResult[] = [];
        if (accounts.find((a) => a.id === accountId)?.provider === "imap") {
          for (const labelId of change.addLabelIds) {
            results.push(await dropOnImap(accountId, threadId, labelId, undo));
          }
          if (change.addLabelIds.includes("STARRED")) continue;
          if (results.every((r) => r.success)) {
            // Local only: the old folder no longer holds it
            for (const labelId of change.removeLabelIds.filter((id) => id !== "STARRED")) {
              await removeThreadLabel(accountId, threadId, labelId, undo);
            }
          }
        } else {
          for (const labelId of change.addLabelIds) {
            results.push(await addThreadLabel(accountId, threadId, labelId, undo));
          }
          // Not added means not moved: keep it where it is
          if (results.every((r) => r.success)) {
            for (const labelId of change.removeLabelIds) {
              results.push(await removeThreadLabel(accountId, threadId, labelId, undo));
            }
          }
        }
        if (results.every((r) => r.success)) moved.push(threadId);
      }
    } catch (err) {
      reportError("Could not move the conversation", err);
    }
    beginThreadRemoval(moved, note);
  };

  return (
    <DndContext
      sensors={sensors}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
    >
      {children}
      <DragOverlay dropAnimation={null}>
        {dragData && (
          <div className="bg-accent text-white text-sm font-medium px-3 py-1.5 rounded-lg shadow-lg pointer-events-none">
            {dragData.threadIds.length === 1
              ? "1 conversation"
              : `${dragData.threadIds.length} conversations`}
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}
