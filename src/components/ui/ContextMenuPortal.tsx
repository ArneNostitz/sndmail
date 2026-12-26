import { useState, useEffect, useRef } from "react";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";
import { menuSurface, menuRow, menuHover, menuFont } from "./menuStyles";
import { useContextMenuStore } from "@/stores/contextMenuStore";
import { useThreadStore } from "@/stores/threadStore";
import { findThread } from "@/stores/threadLookup";
import { useTaskStore } from "@/stores/taskStore";
import { listedAccountIds, useAccountStore } from "@/stores/accountStore";
import { canOpenPeople, getActiveLabel, navigateToPeople } from "@/router/navigate";
import { useComposerStore } from "@/stores/composerStore";
import { archiveThread, markThreadRead, starThread, spamThread, runBulkAction, type BulkTarget } from "@/services/emailActions";
import { pinThread as pinThreadDb, unpinThread as unpinThreadDb, muteThread as muteThreadDb, unmuteThread as unmuteThreadDb } from "@/services/db/threads";
import { deleteConversations, deleteOneMessage } from "@/services/deleteMail";
import { snoozeThread } from "@/services/snooze/snoozeManager";
import { getEnabledQuickStepsForAccount, type DbQuickStep } from "@/services/db/quickSteps";
import { executeQuickStep } from "@/services/quickSteps/executor";
import type { QuickStep, QuickStepAction } from "@/services/quickSteps/types";
import { SnoozeDialog } from "../email/SnoozeDialog";
import {
  Reply,
  ReplyAll,
  Forward,
  Archive,
  Trash2,
  Mail,
  MailOpen,
  Star,
  Clock,
  Pin,
  Ban,
  Tag,
  Tags,
  Filter,
  FolderInput,
  ExternalLink,
  Pencil,
  Copy,
  Layers,
  VolumeX,
  Zap,
  Code,
  RefreshCw,
  ListTodo,
  Building2,
  Sparkles,
} from "lucide-react";
import { hostOf, parsePeopleEntry, PUBLIC_DOMAINS } from "@/utils/peopleScope";
import { triggerSync } from "@/services/gmail/syncManager";
import { useUIStore } from "@/stores/uiStore";
import { setThreadCategory, ALL_CATEGORIES } from "@/services/db/threadCategories";
import { formatDateTime } from "@/utils/date";
import { recipientHeadersFromMessages } from "@/utils/resolveFromAddress";
import { latestIncomingMessage, resolveReplyRecipients } from "@/utils/replyRecipients";
import { collectOwnAddresses } from "@/services/accounts/ownAddresses";
import { isSentByMe } from "@/services/accounts/sentByMe";
import { getMessagesForThread } from "@/services/db/messages";
import { createMailLink } from "@/utils/mailLink";
import { notify, reportError } from "@/stores/toastStore";
import { getIncompleteTaskCount, insertTask } from "@/services/db/tasks";
import { SHOW_TODO_EVENT, notifyTasksChanged, taskFromSelection } from "@/services/tasks/taskSource";
import type { TextAnchor } from "@/utils/textAnchor";
import { extractTask } from "@/services/ai/taskExtraction";
import { createListMessageLink } from "@/services/links/listMessageLink";
import { ARCHIVE_NOTE, SNOOZE_NOTE, SPAM_NOTE, moveNote } from "@/utils/rowNote";
import { undoable } from "@/services/undo";

function buildQuote(msg: { from_name: string | null; from_address: string | null; date: string | number; body_html: string | null; body_text: string | null }): string {
  const date = formatDateTime(msg.date);
  const from = msg.from_name
    ? `${msg.from_name} &lt;${msg.from_address}&gt;`
    : (msg.from_address ?? "Unknown");
  return `<br><br><div style="border-left:2px solid #ccc;padding-left:12px;margin-left:0;color:#666">On ${date}, ${from} wrote:<br>${msg.body_html ?? msg.body_text ?? ""}</div>`;
}

function buildForwardQuote(msg: { from_name: string | null; from_address: string | null; date: string | number; subject: string | null; to_addresses: string | null; body_html: string | null; body_text: string | null }): string {
  const date = formatDateTime(msg.date);
  return `<br><br>---------- Forwarded message ---------<br>From: ${msg.from_name ?? ""} &lt;${msg.from_address ?? ""}&gt;<br>Date: ${date}<br>Subject: ${msg.subject ?? ""}<br>To: ${msg.to_addresses ?? ""}<br><br>${msg.body_html ?? msg.body_text ?? ""}`;
}

export function ContextMenuPortal() {
  const menuType = useContextMenuStore((s) => s.menuType);
  const position = useContextMenuStore((s) => s.position);
  const data = useContextMenuStore((s) => s.data);
  const closeMenu = useContextMenuStore((s) => s.closeMenu);
  const [snoozeTarget, setSnoozeTarget] = useState<
    { threads: { id: string; accountId: string }[] } | null
  >(null);

  if (!menuType) {
    if (snoozeTarget) {
      return (
        <SnoozeDialog
          onSnooze={async (until) => {
            for (const target of snoozeTarget.threads) {
              await snoozeThread(target.accountId, target.id, until);
              useThreadStore.getState().beginThreadRemoval(target.id, SNOOZE_NOTE);
            }
            setSnoozeTarget(null);
          }}
          onClose={() => setSnoozeTarget(null)}
        />
      );
    }
    return null;
  }

  return (
    <>
      {menuType === "sidebarLabel" && (
        <SidebarLabelMenu position={position} data={data} onClose={closeMenu} />
      )}
      {menuType === "sidebarNav" && (
        <SidebarNavMenu position={position} data={data} onClose={closeMenu} />
      )}
      {menuType === "sidebarSmartFolder" && (
        <SidebarSmartFolderMenu position={position} data={data} onClose={closeMenu} />
      )}
      {menuType === "thread" && (
        <ThreadMenu
          position={position}
          data={data}
          onClose={closeMenu}
          onSnooze={setSnoozeTarget}
        />
      )}
      {menuType === "message" && (
        <MessageMenu position={position} data={data} onClose={closeMenu} />
      )}
      {menuType === "textSelection" && (
        <TextSelectionMenu position={position} data={data} onClose={closeMenu} />
      )}
      {snoozeTarget && (
        <SnoozeDialog
          onSnooze={async (until) => {
            for (const target of snoozeTarget.threads) {
              await snoozeThread(target.accountId, target.id, until);
              useThreadStore.getState().beginThreadRemoval(target.id, SNOOZE_NOTE);
            }
            setSnoozeTarget(null);
          }}
          onClose={() => setSnoozeTarget(null)}
        />
      )}
    </>
  );
}

function SidebarSmartFolderMenu({
  position,
  data,
  onClose,
}: {
  position: { x: number; y: number };
  data: Record<string, unknown>;
  onClose: () => void;
}) {
  const query = data["query"] as string | undefined;
  const onEdit = data["onEdit"] as (() => void) | undefined;
  const items: ContextMenuItem[] = [
    {
      id: "smart-folder-query",
      label: query ? `Search: ${query}` : "No search query",
      icon: Code,
      disabled: true,
    },
    { id: "sep-smart-folder", label: "", separator: true },
    {
      id: "edit-smart-folder",
      label: "Edit smart folder setup",
      icon: Pencil,
      action: () => onEdit?.(),
    },
  ];
  return <ContextMenu items={items} position={position} onClose={onClose} />;
}

function SidebarLabelMenu({
  position,
  data,
  onClose,
}: {
  position: { x: number; y: number };
  data: Record<string, unknown>;
  onClose: () => void;
}) {
  const onEdit = data["onEdit"] as (() => void) | undefined;
  const onDelete = data["onDelete"] as (() => void) | undefined;
  const activeAccountId = useAccountStore((s) => s.activeAccountId);

  const handleSync = () => {
    if (!activeAccountId) return;
    const labelId = data["labelId"] as string | undefined;
    useUIStore.getState().setSyncingFolder(labelId ?? "label");
    triggerSync([activeAccountId]);
  };

  const items: ContextMenuItem[] = [
    {
      id: "sync-folder",
      label: "Sync this folder",
      icon: RefreshCw,
      action: handleSync,
    },
    { id: "sep-sync", label: "", separator: true },
    {
      id: "edit-label",
      label: "Edit label",
      icon: Pencil,
      action: () => onEdit?.(),
    },
    {
      id: "delete-label",
      label: "Delete label",
      icon: Trash2,
      danger: true,
      action: () => onDelete?.(),
    },
  ];

  return <ContextMenu items={items} position={position} onClose={onClose} />;
}

function SidebarNavMenu({
  position,
  data,
  onClose,
}: {
  position: { x: number; y: number };
  data: Record<string, unknown>;
  onClose: () => void;
}) {
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const navId = data["navId"] as string;

  const handleSync = () => {
    if (!activeAccountId) return;
    useUIStore.getState().setSyncingFolder(navId);
    triggerSync([activeAccountId]);
  };

  const items: ContextMenuItem[] = [
    {
      id: "sync-folder",
      label: "Sync this folder",
      icon: RefreshCw,
      action: handleSync,
    },
  ];

  return <ContextMenu items={items} position={position} onClose={onClose} />;
}

/** "All emails from …" entries for whoever sent this, by address and by host. */
function peopleMenuItems(address: string | null | undefined): ContextMenuItem[] {
  const sender = address ? parsePeopleEntry(address) : null;
  if (!sender || !canOpenPeople()) return [];
  const host = hostOf(sender);
  return [
    {
      id: "all-from-sender",
      label: `All Emails from ${sender}`,
      icon: Mail,
      action: () => navigateToPeople([sender]),
    },
    ...(host && !PUBLIC_DOMAINS.has(host)
      ? [{
          id: "all-from-host",
          label: `All Emails from @${host}`,
          icon: Building2,
          action: () => navigateToPeople([host]),
        }]
      : []),
  ];
}

/** "Label This Sender" and "Make Rule...", for anyone but the user. */
function senderRuleItems(accountId: string | null, address: string | null | undefined, threadId: string): ContextMenuItem[] {
  const sender = address?.trim().toLowerCase();
  const { accounts } = useAccountStore.getState();
  if (!accountId || !sender || accounts.some((a) => a.email.toLowerCase() === sender)) return [];
  return [{
    id: "label-sender",
    label: "Label This Sender",
    icon: Tags,
    action: () => {
      window.dispatchEvent(new CustomEvent("sndmail-label-sender", { detail: { accountId, address: sender, threadId } }));
    },
  }, {
    id: "make-rule",
    label: "Make Rule...",
    icon: Filter,
    action: () => {
      window.dispatchEvent(new CustomEvent("sndmail-make-rule", { detail: { accountId, address: sender } }));
    },
  }];
}

function ThreadMenu({
  position,
  data,
  onClose,
  onSnooze,
}: {
  position: { x: number; y: number };
  data: Record<string, unknown>;
  onClose: () => void;
  onSnooze: (target: { threads: { id: string; accountId: string }[] }) => void;
}) {
  const threadId = data["threadId"] as string;
  // Subscribed to both, so a search hit outside the loaded page is found too
  const threadMap = useThreadStore((s) => s.threadMap);
  const cachedThreads = useThreadStore((s) => s.cachedThreads);
  const threadById = (id: string) => findThread({ threadMap, cachedThreads }, id);
  const selectedThreadIds = useThreadStore((s) => s.selectedThreadIds);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const activeLabel = getActiveLabel();
  const openComposer = useComposerStore((s) => s.openComposer);
  const [quickSteps, setQuickSteps] = useState<DbQuickStep[]>([]);

  useEffect(() => {
    if (!activeAccountId) return;
    getEnabledQuickStepsForAccount(activeAccountId).then(setQuickSteps).catch(() => {
      // quick_steps table may not exist yet before migration
    });
  }, [activeAccountId]);

  // Determine target threads: if right-clicked thread is in multi-select, use all selected; otherwise just this one
  const isInMultiSelect = selectedThreadIds.has(threadId);
  const targetIds = isInMultiSelect && selectedThreadIds.size > 1
    ? [...selectedThreadIds]
    : [threadId];
  const isMulti = targetIds.length > 1;

  const thread = threadById(threadId);
  const threadAccountId = thread?.accountId ?? activeAccountId;
  if (!thread || !threadAccountId) {
    return <ContextMenu items={[]} position={position} onClose={onClose} />;
  }

  // A unified list spans mailboxes — act on each thread's own account, not
  // whichever mailbox the sidebar happens to have selected. A multi-selection
  // can span accounts too.
  const accountFor = (id: string): string =>
    threadById(id)?.accountId || threadAccountId;

  const isTrashView = activeLabel === "trash";
  const isSpamView = activeLabel === "spam";

  // For single thread: show current state. For multi: be generic
  const isRead = isMulti ? true : thread.isRead;
  const isStarred = isMulti ? false : thread.isStarred;
  const isPinned = isMulti ? false : thread.isPinned;
  const isMuted = isMulti ? false : thread.isMuted;

  const handleReply = async () => {
    const messages = await getMessagesForThread(threadAccountId, thread.id);
    const lastMessage = messages[messages.length - 1];
    if (!lastMessage) return;
    const own = await collectOwnAddresses(useAccountStore.getState().accounts, [threadAccountId]);
    const target = latestIncomingMessage(messages, own) ?? lastMessage;
    const { to } = resolveReplyRecipients(target, "reply", own);
    openComposer({
      mode: "reply",
      to,
      subject: `Re: ${target.subject ?? ""}`,
      bodyHtml: buildQuote(target),
      threadId: target.thread_id,
      inReplyToMessageId: target.id,
      originalRecipients: recipientHeadersFromMessages(messages),
      accountId: threadAccountId,
    });
  };

  const handleReplyAll = async () => {
    const messages = await getMessagesForThread(threadAccountId, thread.id);
    const lastMessage = messages[messages.length - 1];
    if (!lastMessage) return;
    const own = await collectOwnAddresses(useAccountStore.getState().accounts, [threadAccountId]);
    const target = latestIncomingMessage(messages, own) ?? lastMessage;
    const { to, cc } = resolveReplyRecipients(target, "replyAll", own);
    openComposer({
      mode: "replyAll",
      to,
      cc,
      subject: `Re: ${target.subject ?? ""}`,
      bodyHtml: buildQuote(target),
      threadId: target.thread_id,
      inReplyToMessageId: target.id,
      originalRecipients: recipientHeadersFromMessages(messages),
      accountId: threadAccountId,
    });
  };

  const handleForward = async () => {
    const messages = await getMessagesForThread(threadAccountId, thread.id);
    const lastMessage = messages[messages.length - 1];
    if (!lastMessage) return;
    openComposer({
      mode: "forward",
      to: [],
      subject: `Fwd: ${lastMessage.subject ?? ""}`,
      bodyHtml: buildForwardQuote(lastMessage),
      threadId: lastMessage.thread_id,
      inReplyToMessageId: lastMessage.id,
      originalRecipients: recipientHeadersFromMessages(messages),
      accountId: threadAccountId,
    });
  };

  const handleCopyMessageLink = async () => {
    try {
      const messages = await getMessagesForThread(threadAccountId, thread.id);
      const accountState = useAccountStore.getState();
      const ownAccountIds = [...new Set([...listedAccountIds(accountState), threadAccountId])];
      const own = activeLabel === "inbox"
        ? await collectOwnAddresses(accountState.accounts, ownAccountIds)
        : [];
      const link = createListMessageLink(messages, threadAccountId, thread.id, activeLabel, own);
      if (!link) {
        reportError("Could not copy message link", "No matching message is available in this conversation.");
        return;
      }
      const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
      await writeText(link);
      notify("success", "Message link copied");
    } catch (error) { reportError("Could not copy message link", error); }
  };

  const targets = (): BulkTarget[] =>
    targetIds.map((threadId) => ({ accountId: accountFor(threadId), threadId }));

  const handleArchive = async () => {
    const undo = undoable(ARCHIVE_NOTE, targetIds.length);
    await runBulkAction(
      targets(),
      ({ accountId, threadId }) => archiveThread(accountId, threadId, [], undo),
      { removes: ARCHIVE_NOTE },
    );
  };

  const handleDelete = () => deleteConversations(targets());
  const handleDeleteWhole = () => deleteConversations(targets(), { whole: true });

  const handleToggleRead = async () => {
    for (const id of targetIds) {
      const t = threadById(id);
      if (!t) continue;
      await markThreadRead(accountFor(id), id, [], !t.isRead);
    }
  };

  const handleToggleStar = async () => {
    for (const id of targetIds) {
      const t = threadById(id);
      if (!t) continue;
      await starThread(accountFor(id), id, [], !t.isStarred);
    }
  };

  const handleTogglePin = async () => {
    for (const id of targetIds) {
      const t = threadById(id);
      if (!t) continue;
      const newPinned = !t.isPinned;
      useThreadStore.getState().updateThread(id, { isPinned: newPinned });
      if (newPinned) {
        await pinThreadDb(accountFor(id), id);
      } else {
        await unpinThreadDb(accountFor(id), id);
      }
    }
  };

  const handleSpam = async () => {
    const undo = undoable(isSpamView ? moveNote("INBOX") : SPAM_NOTE, targetIds.length);
    for (const id of targetIds) {
      await spamThread(accountFor(id), id, [], !isSpamView, undo);
    }
  };

  const handleSnooze = () => {
    onSnooze({
      threads: targetIds.map((id) => ({ id, accountId: accountFor(id) })),
    });
  };

  const handleToggleMute = async () => {
    for (const id of targetIds) {
      const t = threadById(id);
      if (!t) continue;
      const newMuted = !t.isMuted;
      if (newMuted) {
        await muteThreadDb(accountFor(id), id);
        await archiveThread(accountFor(id), id, []);
      } else {
        await unmuteThreadDb(accountFor(id), id);
        useThreadStore.getState().updateThread(id, { isMuted: false });
      }
    }
  };

  const handlePopOut = async () => {
    try {
      const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      const windowLabel = `thread-${thread.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
      const url = `index.html?thread=${encodeURIComponent(thread.id)}&account=${encodeURIComponent(thread.accountId)}`;
      const existing = await WebviewWindow.getByLabel(windowLabel);
      if (existing) {
        await existing.setFocus();
        return;
      }
      const win = new WebviewWindow(windowLabel, {
        url,
        title: thread.subject ?? "Thread",
        width: 800,
        height: 700,
        center: true,
        dragDropEnabled: false,
      });
      win.once("tauri://error", (e) => {
        console.error("Failed to create pop-out window:", e);
      });
    } catch (err) {
      console.error("Failed to open pop-out window:", err);
    }
  };

  const items: ContextMenuItem[] = [
    {
      id: "reply",
      label: "Reply",
      icon: Reply,
      shortcutId: "action.reply",
      disabled: isMulti,
      action: handleReply,
    },
    {
      id: "reply-all",
      label: "Reply All",
      icon: ReplyAll,
      shortcutId: "action.replyAll",
      disabled: isMulti,
      action: handleReplyAll,
    },
    {
      id: "forward",
      label: "Forward",
      icon: Forward,
      shortcutId: "action.forward",
      disabled: isMulti,
      action: handleForward,
    },
    { id: "sep-1", label: "", separator: true },
    ...(isMulti ? [] : peopleMenuItems(thread.fromAddress)),
    ...(!isMulti ? [{
      id: "copy-message-link",
      label: "Copy Message Link",
      icon: ExternalLink,
      action: handleCopyMessageLink,
    } as ContextMenuItem] : []),
    {
      id: "archive",
      label: "Archive",
      icon: Archive,
      shortcutId: "action.archive",
      action: handleArchive,
    },
    {
      id: "delete",
      label: isTrashView ? "Delete Permanently" : "Delete",
      icon: Trash2,
      shortcutId: "action.delete",
      danger: isTrashView,
      action: handleDelete,
    },
    ...(isTrashView ? [] : [{
      id: "delete-conversation",
      label: isMulti ? "Delete Whole Conversations" : "Delete Whole Conversation",
      icon: Trash2,
      action: handleDeleteWhole,
    } as ContextMenuItem]),
    {
      id: "toggle-read",
      label: isRead ? "Mark as Unread" : "Mark as Read",
      icon: isRead ? Mail : MailOpen,
      action: handleToggleRead,
    },
    {
      id: "toggle-star",
      label: isStarred ? "Unstar" : "Star",
      icon: Star,
      shortcutId: "action.star",
      action: handleToggleStar,
    },
    { id: "sep-2", label: "", separator: true },
    {
      id: "snooze",
      label: "Snooze...",
      icon: Clock,
      action: handleSnooze,
    },
    {
      id: "toggle-pin",
      label: isPinned ? "Unpin" : "Pin",
      icon: Pin,
      shortcutId: "action.pin",
      action: handleTogglePin,
    },
    {
      id: "toggle-mute",
      label: isMuted ? "Unmute" : "Mute",
      icon: VolumeX,
      shortcutId: "action.mute",
      action: handleToggleMute,
    },
    {
      id: "spam",
      label: isSpamView ? "Not Spam" : "Report Spam",
      icon: Ban,
      shortcutId: "action.spam",
      action: handleSpam,
    },
    { id: "sep-3", label: "", separator: true },
    {
      id: "label",
      label: "Label",
      icon: Tag,
      shortcutId: "action.label",
      action: () => {
        window.dispatchEvent(new CustomEvent("sndmail-label-threads", { detail: { threadIds: [...targetIds] } }));
      },
    },
    ...(isMulti ? [] : senderRuleItems(threadAccountId, thread.fromAddress, threadId)),
    {
      id: "move-to-folder",
      label: "Move to Folder",
      icon: FolderInput,
      shortcutId: "action.moveToFolder",
      action: () => {
        window.dispatchEvent(new CustomEvent("sndmail-move-to-folder", { detail: { threadIds: [...targetIds] } }));
      },
    },
    {
      id: "move-to-category",
      label: "Move to Category",
      icon: Layers,
      children: ALL_CATEGORIES.map((cat) => ({
        id: `cat-${cat}`,
        label: cat,
        action: async () => {
          for (const id of targetIds) {
            await setThreadCategory(accountFor(id), id, cat, true);
          }
          window.dispatchEvent(new Event("sndmail-sync-done"));
        },
      })),
    },
    ...(quickSteps.length > 0
      ? [
          { id: "sep-4", label: "", separator: true },
          {
            id: "quick-steps",
            label: "Quick Steps",
            icon: Zap,
            children: quickSteps.map((qs) => {
              let parsedActions: QuickStepAction[] = [];
              try {
                parsedActions = JSON.parse(qs.actions_json) as QuickStepAction[];
              } catch { /* ignore */ }
              return {
                id: `qs-${qs.id}`,
                label: qs.name,
                action: async () => {
                  const step: QuickStep = {
                    id: qs.id,
                    accountId: qs.account_id,
                    name: qs.name,
                    description: qs.description,
                    shortcut: qs.shortcut,
                    actions: parsedActions,
                    icon: qs.icon,
                    isEnabled: qs.is_enabled === 1,
                    continueOnError: qs.continue_on_error === 1,
                    sortOrder: qs.sort_order,
                    createdAt: qs.created_at,
                  };
                  // A selection can span mailboxes — run the step once per account
                  const byAccount = new Map<string, string[]>();
                  for (const id of targetIds) {
                    const acc = accountFor(id);
                    byAccount.set(acc, [...(byAccount.get(acc) ?? []), id]);
                  }
                  for (const [acc, ids] of byAccount) {
                    await executeQuickStep(step, ids, acc);
                  }
                },
              };
            }),
          } as ContextMenuItem,
        ]
      : []),
    {
      id: "pop-out",
      label: "Open in New Window",
      icon: ExternalLink,
      disabled: isMulti,
      action: handlePopOut,
    },
  ];

  return <ContextMenu items={items} position={position} onClose={onClose} />;
}

function MessageMenu({
  position,
  data,
  onClose,
}: {
  position: { x: number; y: number };
  data: Record<string, unknown>;
  onClose: () => void;
}) {
  const openComposer = useComposerStore((s) => s.openComposer);

  const messageId = data["messageId"] as string;
  const threadId = data["threadId"] as string;
  const accountId = data["accountId"] as string | null;
  const fromAddress = data["fromAddress"] as string | null;
  const sentByMe = data["sentByMe"] as number | null | undefined;
  const fromName = data["fromName"] as string | null;
  const replyTo = data["replyTo"] as string | null;
  const toAddresses = data["toAddresses"] as string | null;
  const ccAddresses = data["ccAddresses"] as string | null;
  const subject = data["subject"] as string | null;
  const date = data["date"] as string | number;
  const bodyHtml = data["bodyHtml"] as string | null;
  const bodyText = data["bodyText"] as string | null;

  const msg = { from_name: fromName, from_address: fromAddress, date, body_html: bodyHtml, body_text: bodyText, subject, to_addresses: toAddresses };

  const handleReply = async () => {
    const own = accountId
      ? await collectOwnAddresses(useAccountStore.getState().accounts, [accountId])
      : [];
    const selectedIsOwn = isSentByMe({ from_address: fromAddress, sent_by_me: sentByMe }, new Set(own));
    const messages = selectedIsOwn && accountId ? await getMessagesForThread(accountId, threadId) : [];
    const incomingTarget = selectedIsOwn ? latestIncomingMessage(messages, own) : undefined;
    const target = incomingTarget ?? { from_address: fromAddress, reply_to: replyTo };
    if (!target.from_address && !target.reply_to) return;
    const { to } = resolveReplyRecipients(target, "reply", own);
    const targetMessage = incomingTarget;
    openComposer({
      mode: "reply",
      to,
      subject: `Re: ${targetMessage?.subject ?? subject ?? ""}`,
      bodyHtml: buildQuote(targetMessage ?? msg),
      threadId,
      inReplyToMessageId: targetMessage?.id ?? messageId,
      originalRecipients: [toAddresses, ccAddresses].filter((h): h is string => !!h),
      accountId,
    });
  };

  const handleReplyAll = async () => {
    const own = accountId
      ? await collectOwnAddresses(useAccountStore.getState().accounts, [accountId])
      : [];
    const selectedIsOwn = isSentByMe({ from_address: fromAddress, sent_by_me: sentByMe }, new Set(own));
    const messages = selectedIsOwn && accountId ? await getMessagesForThread(accountId, threadId) : [];
    const incomingTarget = selectedIsOwn ? latestIncomingMessage(messages, own) : undefined;
    const target = incomingTarget ?? { from_address: fromAddress, reply_to: replyTo, to_addresses: toAddresses, cc_addresses: ccAddresses };
    if (!target.from_address && !target.reply_to) return;
    const { to, cc } = resolveReplyRecipients(target, "replyAll", own);
    const targetMessage = incomingTarget;
    openComposer({
      mode: "replyAll",
      to,
      cc,
      subject: `Re: ${targetMessage?.subject ?? subject ?? ""}`,
      bodyHtml: buildQuote(targetMessage ?? msg),
      threadId,
      inReplyToMessageId: targetMessage?.id ?? messageId,
      originalRecipients: [toAddresses, ccAddresses].filter((h): h is string => !!h),
      accountId,
    });
  };

  const handleForward = () => {
    openComposer({
      mode: "forward",
      to: [],
      subject: `Fwd: ${subject ?? ""}`,
      bodyHtml: buildForwardQuote(msg),
      threadId,
      inReplyToMessageId: messageId,
      originalRecipients: [toAddresses, ccAddresses].filter((h): h is string => !!h),
      accountId,
    });
  };

  const handleCopy = async () => {
    const text = bodyText ?? "";
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Fallback: no-op in non-secure contexts
    }
  };

  const items: ContextMenuItem[] = [
    {
      id: "reply",
      label: "Reply",
      icon: Reply,
      shortcutId: "action.reply",
      action: handleReply,
    },
    {
      id: "reply-all",
      label: "Reply All",
      icon: ReplyAll,
      shortcutId: "action.replyAll",
      action: handleReplyAll,
    },
    {
      id: "forward",
      label: "Forward",
      icon: Forward,
      shortcutId: "action.forward",
      action: handleForward,
    },
    { id: "sep-1", label: "", separator: true },
    ...peopleMenuItems(fromAddress),
    ...senderRuleItems(accountId, fromAddress, threadId),
    {
      id: "copy-text",
      label: "Copy Message Text",
      icon: Copy,
      action: handleCopy,
    },
    ...(accountId
      ? [
          {
            id: "copy-message-link",
            label: "Copy Message Link",
            icon: ExternalLink,
            action: async () => {
              try {
                const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
                await writeText(createMailLink({ accountId, threadId, messageId }));
                notify("success", "Message link copied");
              } catch (error) { reportError("Could not copy message link", error); }
            },
          },
          {
            id: "copy-message-ids",
            label: "Copy Message IDs",
            icon: Copy,
            action: async () => {
              try {
                const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
                await writeText(JSON.stringify({ accountId, threadId, messageId }, null, 2));
                notify("success", "Message IDs copied");
              } catch (error) { reportError("Could not copy message IDs", error); }
            },
          },
          { id: "sep-2", label: "", separator: true },
          {
            id: "delete-message",
            label: "Delete This Email",
            icon: Trash2,
            action: () => deleteOneMessage(accountId, threadId, messageId),
          },
          {
            id: "view-source",
            label: "View Source",
            icon: Code,
            action: () => {
              window.dispatchEvent(
                new CustomEvent("sndmail-view-raw-message", {
                  detail: { messageId, accountId },
                }),
              );
            },
          },
        ]
      : []),
  ];

  return <ContextMenu items={items} position={position} onClose={onClose} />;
}

function TextSelectionMenu({
  position,
  data,
  onClose,
}: {
  position: { x: number; y: number };
  data: Record<string, unknown>;
  onClose: () => void;
}) {
  const accountId = data["accountId"] as string | null;
  const threadId = data["threadId"] as string | null;
  const messageId = (data["messageId"] as string | undefined) ?? null;
  const rfcMessageId = (data["rfcMessageId"] as string | null | undefined) ?? null;
  const getAnchor = data["getAnchor"] as (() => TextAnchor | null) | undefined;
  const text = (data["text"] as string | undefined)?.trim() ?? "";
  const canMakeTask = !!accountId && !!threadId && !!text;
  const isContextMenu = data["contextMenu"] === true;
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [creating, setCreating] = useState<"task" | "ai" | null>(null);

  useEffect(() => {
    if (isContextMenu) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!popoverRef.current?.contains(event.target as Node)) onClose();
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [onClose, isContextMenu]);

  useEffect(() => {
    const popover = popoverRef.current;
    if (!popover) return;
    const rect = popover.getBoundingClientRect();
    const left = Math.min(Math.max(4, position.x), window.innerWidth - rect.width - 4);
    const top = Math.min(Math.max(4, position.y + 8), window.innerHeight - rect.height - 4);
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;
  }, [position]);

  const createLinkedTask = async (task: {
    title: string;
    description?: string | null;
    priority?: import("@/services/db/tasks").TaskPriority;
    dueDate?: number | null;
  }, anchor: TextAnchor | null) => {
    if (!accountId || !threadId) return;
    const taskId = await insertTask({
      accountId,
      threadId,
      threadAccountId: accountId,
      ...task,
      ...(anchor
        ? {
            sourceMessageId: messageId,
            sourceAnchor: JSON.stringify({ ...anchor, text, rfcMessageId }),
          }
        : {}),
    });
    const store = useTaskStore.getState();
    store.setIncompleteCount(await getIncompleteTaskCount(accountId));
    store.setSelectedTaskId(taskId);
    // The subject line is selected in this document; a body clears its own
    window.getSelection()?.removeAllRanges();
    // Stay with the email: the task appears beside it, joined to its text. No
    // toast says so, because it would cover the very corner that shows it
    notifyTasksChanged();
    window.dispatchEvent(new CustomEvent(SHOW_TODO_EVENT));
    if (anchor) store.flashTask(taskId, 2000);
    return taskId;
  };

  const makeTask = async () => {
    if (!canMakeTask || creating) return;
    setCreating("task");
    try {
      await createLinkedTask(taskFromSelection(text), getAnchor?.() ?? null);
      onClose();
    } catch (error) {
      reportError("Could not create task", error);
      setCreating(null);
    }
  };

  const makeAiTask = async () => {
    if (!canMakeTask || creating || !accountId || !threadId) return;
    setCreating("ai");
    try {
      // Read now: the selection may be gone by the time the AI answers
      const anchor = getAnchor?.() ?? null;
      const messages = await getMessagesForThread(accountId, threadId);
      const extracted = await extractTask(threadId, accountId, messages, text);
      await createLinkedTask({
        title: extracted.title,
        // Preserve the exact selection alongside the AI's concise summary.
        description: extracted.description
          ? `${extracted.description}\n\nSelected text: ${text}`
          : text,
        priority: extracted.priority,
        dueDate: extracted.dueDate,
      }, anchor);
      onClose();
    } catch (error) {
      reportError("Could not create AI task", error);
      setCreating(null);
    }
  };

  if (isContextMenu) {
    return <ContextMenu position={position} onClose={onClose} items={[
      { id: "copy-selection", label: "Copy", icon: Copy, action: () => {
        void import("@tauri-apps/plugin-clipboard-manager")
          .then(({ writeText }) => writeText(text))
          .catch((error) => reportError("Could not copy", error));
      } },
      { id: "selection-divider", label: "", separator: true },
      { id: "make-task", label: "Make task", icon: ListTodo, disabled: !canMakeTask || !!creating, action: () => { void makeTask(); } },
      { id: "make-ai-task", label: "Make AI task", icon: Sparkles, disabled: !canMakeTask || !!creating, action: () => { void makeAiTask(); } },
    ]} />;
  }

  return (
    <div
      ref={popoverRef}
      role="group"
      aria-label="Create task from selected text"
      className={`${menuSurface} flex items-center`}
      style={{ ...menuFont, left: position.x, top: position.y + 8 }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        disabled={!canMakeTask || !!creating}
        onClick={() => void makeTask()}
        className={`${menuRow} ${menuHover} whitespace-nowrap`}
      >
        <ListTodo size={13} />
        {creating === "task" ? "Creating..." : "Make task"}
      </button>
      <span className="h-4 w-px bg-border-secondary" aria-hidden="true" />
      <button
        type="button"
        disabled={!canMakeTask || !!creating}
        onClick={() => void makeAiTask()}
        className={`${menuRow} ${menuHover} whitespace-nowrap text-accent`}
      >
        <Sparkles size={13} />
        {creating === "ai" ? "Building..." : "Make AI task"}
      </button>
    </div>
  );
}
