import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { X, Mail, ExternalLink } from "lucide-react";
import { getMessagesForThread, type DbMessage } from "@/services/db/messages";
import { getThreadById, getThreadLabelIds } from "@/services/db/threads";
import { useThreadStore } from "@/stores/threadStore";
import { navigateToThread } from "@/router/navigate";
import { formatFullDate } from "@/utils/date";
import { useTimeFormat } from "@/hooks/useTimeFormat";
import { EmailRenderer, type EmailSelectionRequest } from "@/components/email/EmailRenderer";
import { SubjectWithTodos } from "./SubjectWithTodos";
import { useThreadTodos } from "@/hooks/useThreadTodos";
import { useRevealTodo } from "@/hooks/useRevealTodo";
import { resolveSourceMessages } from "@/services/tasks/taskSource";
import { useTaskStore } from "@/stores/taskStore";
import { useContextMenuStore } from "@/stores/contextMenuStore";
import { getAllowlistedSenders } from "@/services/db/imageAllowlist";
import { getSetting } from "@/services/db/settings";
import type { DbTask } from "@/services/db/tasks";

import { Tooltip } from "@/components/ui/Tooltip";
interface TaskEmailSidebarProps {
  /** The task being worked, whose own message and text are shown. */
  task: DbTask;
  accountId: string;
  threadId: string;
  onClose: () => void;
}

/**
 * Reference panel on the Tasks page: shows the email thread a selected task
 * was created from, so the task can be worked without leaving the page. A task
 * made from selected text opens on the message that holds it, scrolled there.
 */
export function TaskEmailSidebar({ task, accountId, threadId, onClose }: TaskEmailSidebarProps) {
  // Repaint when the 12/24-hour preference changes
  useTimeFormat();
  const [messages, setMessages] = useState<DbMessage[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    getMessagesForThread(accountId, threadId)
      .then((msgs) => {
        if (cancelled) return;
        setMessages(msgs);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setMessages([]);
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [accountId, threadId]);

  // Mirrors ContactSidebar: make sure the thread is in the store before navigating
  const handleOpenInInbox = useCallback(async () => {
    const { threads, threadMap, setThreads } = useThreadStore.getState();
    if (!threadMap.has(threadId)) {
      const dbThread = await getThreadById(accountId, threadId);
      if (!dbThread) return;
      const labelIds = await getThreadLabelIds(accountId, threadId);
      setThreads([
        ...threads,
        {
          id: dbThread.id,
          accountId: dbThread.account_id,
          subject: dbThread.subject,
          snippet: dbThread.snippet,
          lastMessageAt: dbThread.last_message_at ?? 0,
          messageCount: dbThread.message_count,
          isRead: dbThread.is_read === 1,
          isStarred: dbThread.is_starred === 1,
          isPinned: dbThread.is_pinned === 1,
          isMuted: dbThread.is_muted === 1,
          hasAttachments: dbThread.has_attachments === 1,
          labelIds,
          fromName: dbThread.from_name,
          fromAddress: dbThread.from_address,
        },
      ]);
    }
    // The thread scrolls to the text once it has loaded
    useTaskStore.getState().requestReveal(task);
    navigateToThread(threadId);
  }, [accountId, threadId, task]);

  const threadIds = useMemo(() => [threadId], [threadId]);
  useThreadTodos(accountId, threadIds, messages);

  const message = useMemo(() => {
    const sourceId = resolveSourceMessages([task], messages)[0]?.source_message_id;
    return messages.find((m) => m.id === sourceId) ?? messages[messages.length - 1];
  }, [task, messages]);

  // Same rules as the inbox, so an allowed sender's mail is not stripped here
  const [showImages, setShowImages] = useState(false);
  const sender = message?.from_address ?? null;
  useEffect(() => {
    let cancelled = false;
    setShowImages(false);
    Promise.all([
      getSetting("block_remote_images"),
      sender ? getAllowlistedSenders(accountId, [sender]) : new Set<string>(),
    ])
      .then(([block, allowed]) => {
        if (!cancelled) setShowImages(block === "false" || (!!sender && allowed.has(sender)));
      })
      .catch(() => {
        // Images simply stay blocked
      });
    return () => { cancelled = true; };
  }, [accountId, sender]);

  // Go to the text when a task is picked, not again when it is edited
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [reveal, setReveal] = useState<DbTask | null>(null);
  useEffect(() => {
    if (!loading && task.source_anchor) setReveal({ ...task });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.id, loading]);
  useRevealTodo(rootRef, reveal, () => setReveal(null));

  const handleSelection = useCallback((request: EmailSelectionRequest) => {
    if (!message) return;
    useContextMenuStore.getState().openMenu("textSelection", request.position, {
      accountId,
      threadId: message.thread_id,
      messageId: message.id,
      rfcMessageId: message.message_id_header,
      text: request.text,
      contextMenu: request.contextMenu,
      getAnchor: request.getAnchor,
    });
  }, [accountId, message]);

  return (
    <div ref={rootRef} className="w-96 border-l border-border-primary bg-bg-primary/50 flex flex-col shrink-0 min-h-0">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-border-secondary shrink-0">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-text-primary">
          <Mail size={14} className="text-accent" />
          Linked email
        </h3>
        <div className="flex items-center gap-1">
          <Tooltip content="Open in inbox"><button
            onClick={handleOpenInInbox}

            className="p-1 text-text-tertiary hover:text-text-primary transition-colors"
          >
            <ExternalLink size={13} />
          </button></Tooltip>
          <button
            onClick={onClose}
            className="p-1 text-text-tertiary hover:text-text-primary transition-colors"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto min-h-0">
        {loading ? (
          <p className="text-xs text-text-tertiary text-center py-8">Loading...</p>
        ) : !message ? (
          <p className="text-xs text-text-tertiary text-center py-8">
            The linked email is no longer available
          </p>
        ) : (
          <div className="p-4">
            <h4 className="text-sm font-semibold text-text-primary mb-1">
              <SubjectWithTodos subject={message.subject} accountId={accountId} threadId={message.thread_id} />
            </h4>
            <p className="text-xs text-text-secondary">
              {message.from_name ?? message.from_address ?? "Unknown"}
            </p>
            <p className="text-xs text-text-tertiary mb-3">
              {formatFullDate(message.date)}
              {messages.length > 1 && ` · ${messages.length} messages in thread`}
            </p>
            <div className="border-t border-border-secondary pt-3">
              <EmailRenderer
                html={message.body_html}
                text={message.body_text}
                key={message.id}
                blockImages={!showImages}
                onSelectionContextMenu={handleSelection}
                senderAddress={message.from_address}
                accountId={accountId}
                messageId={message.id}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
