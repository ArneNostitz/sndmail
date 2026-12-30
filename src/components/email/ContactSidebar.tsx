import { useState, useEffect, useRef, useCallback, useMemo, type ReactNode } from "react";
import {
  Mail, Send, Copy, Star, UserPlus, Check, PenLine, Building2, Pin,
} from "lucide-react";
import {
  getContactByEmail, getContactStats,
  upsertContact, updateContact, updateContactNotes,
  getAttachmentsFromContact, getContactsFromSameDomain, getLatestAuthResult,
  type ContactStats, type DbContact, type ContactAttachment, type SameDomainContact,
} from "@/services/db/contacts";
import { isVipSender, addVipSender, removeVipSender } from "@/services/db/notificationVips";
import { fetchAndCacheGravatarUrl } from "@/services/contacts/gravatar";
import { useUIStore } from "@/stores/uiStore";
import { useComposerStore } from "@/stores/composerStore";
import { getThreadsWithContact } from "@/services/db/threads";
import { cacheThreadForOpening } from "@/services/threads/openThread";
import { canOpenPeople, navigateToPeople, navigateToThread } from "@/router/navigate";
import { formatRelativeDate } from "@/utils/date";
import { PUBLIC_DOMAINS } from "@/utils/peopleScope";
import { formatFileSize, getFileIcon } from "@/utils/fileTypeHelpers";
import { DetailsSection } from "./DetailsSection";
import { AuthBadge } from "./AuthBadge";
import { ThreadFilesSection } from "./ThreadFilesSection";
import { AttachmentPreview, AttachmentSaveButton, attachmentRef } from "./AttachmentList";
import { quickLookAttachments } from "@/services/attachments/attachmentActions";
import type { DbAttachment } from "@/services/db/attachments";
import { useTimeFormat } from "@/hooks/useTimeFormat";

import { Tooltip } from "@/components/ui/Tooltip";
/** Shared-files rows come from the contacts query; the attachment tools want the attachments-table shape. */
function toDbAttachment(att: ContactAttachment): DbAttachment {
  return {
    id: att.id,
    message_id: att.message_id,
    account_id: att.account_id,
    filename: att.filename,
    mime_type: att.mime_type,
    size: att.size,
    gmail_attachment_id: att.gmail_attachment_id,
    content_id: null,
    is_inline: 0,
    local_path: null,
  };
}

interface ContactSidebarProps {
  email: string;
  name: string | null;
  accountId: string;
  threadId?: string;
  /** Lowercased addresses the user sends from, so "recent" means an exchange. */
  ownAddresses?: Set<string>;
  /** The conversation's tasks, placed right under the person. */
  tasks?: ReactNode;
}

export function ContactSidebar({ email, name, accountId, threadId, ownAddresses, tasks }: ContactSidebarProps) {
  // A Set identity changes every render of the parent; the addresses do not
  const ownAddressKey = ownAddresses ? [...ownAddresses].sort().join(",") : "";
  const ownAddressList = useMemo(
    () => (ownAddressKey ? ownAddressKey.split(",") : []),
    [ownAddressKey],
  );
  // Repaint when the 12/24-hour preference changes
  useTimeFormat();
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [stats, setStats] = useState<ContactStats | null>(null);
  const [recentThreads, setRecentThreads] = useState<{ thread_id: string; subject: string | null; last_message_at: number | null }[]>([]);
  const [contact, setContact] = useState<DbContact | null>(null);
  const [isVip, setIsVip] = useState(false);
  const [notes, setNotes] = useState("");
  const [attachments, setAttachments] = useState<ContactAttachment[]>([]);
  const [filePreviewIndex, setFilePreviewIndex] = useState<number | null>(null);
  // The files ←/→ can move through in the preview: every fetchable shared file
  const openableFiles = useMemo(
    () => attachments.filter((a) => a.gmail_attachment_id).map(toDbAttachment),
    [attachments],
  );
  const [sameDomainContacts, setSameDomainContacts] = useState<SameDomainContact[]>([]);
  const [authResults, setAuthResults] = useState<string | null>(null);
  const [copyFeedback, setCopyFeedback] = useState(false);
  const [addedFeedback, setAddedFeedback] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [editNameValue, setEditNameValue] = useState("");

  const loadedRef = useRef<string | null>(null);
  const notesTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const addedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleThreadClick = useCallback(async (threadId: string) => {
    // Stay on this person while their conversations are browsed
    useUIStore.getState().pinContact({ email, name: name ?? null });

    // Cached rather than appended to the list: browsing someone's past
    // conversations should not rearrange the mailbox you are looking at.
    if (!(await cacheThreadForOpening(accountId, threadId))) return;
    navigateToThread(threadId);
  }, [accountId, email, name]);

  useEffect(() => {
    if (!email) return;
    loadedRef.current = email;
    let cancelled = false;

    // Load contact + avatar
    getContactByEmail(email).then((c) => {
      if (cancelled) return;
      setContact(c);
      setNotes(c?.notes ?? "");
      if (c?.avatar_url) {
        setAvatarUrl(c.avatar_url);
      } else {
        fetchAndCacheGravatarUrl(email).then((url) => {
          if (!cancelled) setAvatarUrl(url);
        });
      }
    });

    // Load stats
    getContactStats(email).then((s) => { if (!cancelled) setStats(s); });

    // Load recent threads
    // Threads the two of them actually exchanged, in this mailbox — matching
    // on "they sent it" alone listed every unrelated mail from that address
    getThreadsWithContact(accountId, email, null, ownAddressList, 5).then((rows) => {
      if (cancelled) return;
      setRecentThreads(rows.map((r) => ({
        thread_id: r.id,
        subject: r.subject,
        last_message_at: r.last_message_at,
      })));
    }).catch(() => { if (!cancelled) setRecentThreads([]); });

    // Load VIP status
    isVipSender(accountId, email).then((v) => { if (!cancelled) setIsVip(v); });

    // Load attachments from contact
    getAttachmentsFromContact(email).then((a) => { if (!cancelled) setAttachments(a); });

    // Load same-domain contacts
    getContactsFromSameDomain(email).then((c) => { if (!cancelled) setSameDomainContacts(c); });

    // Load auth results
    getLatestAuthResult(email).then((r) => { if (!cancelled) setAuthResults(r); });

    return () => { cancelled = true; };
  }, [email, accountId, ownAddressKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // -- Event handlers --

  const handleCompose = useCallback(() => {
    useComposerStore.getState().openComposer({ mode: "new", to: [email] });
  }, [email]);

  const handleCopyEmail = useCallback(() => {
    navigator.clipboard.writeText(email);
    setCopyFeedback(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopyFeedback(false), 1500);
  }, [email]);

  const handleToggleVip = useCallback(async () => {
    if (isVip) {
      await removeVipSender(accountId, email);
      setIsVip(false);
    } else {
      await addVipSender(accountId, email, name ?? undefined);
      setIsVip(true);
    }
  }, [accountId, email, name, isVip]);

  const handleNotesChange = useCallback((value: string) => {
    setNotes(value);
    if (notesTimerRef.current) clearTimeout(notesTimerRef.current);
    notesTimerRef.current = setTimeout(() => {
      updateContactNotes(email, value);
    }, 1000);
  }, [email]);

  const handleNotesBlur = useCallback(() => {
    if (notesTimerRef.current) {
      clearTimeout(notesTimerRef.current);
      notesTimerRef.current = null;
    }
    updateContactNotes(email, notes);
  }, [email, notes]);

  const handleAddContact = useCallback(async () => {
    await upsertContact(email, name);
    const c = await getContactByEmail(email);
    setContact(c);
    setAddedFeedback(true);
    if (addedTimerRef.current) clearTimeout(addedTimerRef.current);
    addedTimerRef.current = setTimeout(() => setAddedFeedback(false), 1500);
  }, [email, name]);

  const handleStartEditName = useCallback(() => {
    setEditNameValue(contact?.display_name ?? name ?? "");
    setEditingName(true);
  }, [contact, name]);

  const handleSaveEditName = useCallback(async () => {
    if (!contact) return;
    const trimmed = editNameValue.trim();
    await updateContact(contact.id, trimmed || null);
    setContact({ ...contact, display_name: trimmed || null });
    setEditingName(false);
  }, [contact, editNameValue]);

  // Cleanup all timers on unmount
  useEffect(() => {
    return () => {
      if (notesTimerRef.current) clearTimeout(notesTimerRef.current);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (addedTimerRef.current) clearTimeout(addedTimerRef.current);
    };
  }, []);

  const displayName = contact?.display_name ?? name ?? email.split("@")[0];
  const initial = (displayName?.[0] ?? "?").toUpperCase();
  const pinnedContact = useUIStore((s) => s.pinnedContact);
  const clearPinnedContact = useUIStore((s) => s.clearPinnedContact);
  const isPinned = pinnedContact?.email === email;

  // Files of the open conversation have their own list above this one
  const otherFiles = attachments.filter((a) => a.thread_id !== threadId);
  const facts = stats && [
    `${stats.emailCount} email${stats.emailCount === 1 ? "" : "s"}`,
    stats.firstEmail && `first ${formatRelativeDate(stats.firstEmail)}`,
    stats.lastEmail && `last ${formatRelativeDate(stats.lastEmail)}`,
  ].filter(Boolean).join(" \u00B7 ");
  const actionClass = "rounded-lg p-1.5 text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary";

  const domain = email.includes("@") ? email.split("@")[1] : null;

  return (
    <div>
      <div className="px-3 py-3">
        {isPinned && (
          <Tooltip content="Stop following this contact and go back to the open message's sender"><button
            onClick={() => clearPinnedContact()}
            className="mb-2 flex items-center gap-1 rounded bg-accent/10 px-1.5 py-0.5 text-[0.625rem] text-accent transition-colors hover:bg-accent/20"
          >
            <Pin size={10} />
            Pinned
          </button></Tooltip>
        )}

        {/* Who it is */}
        <div className="flex items-center gap-2.5">
          {avatarUrl ? (
            <img src={avatarUrl} alt={displayName} className="h-10 w-10 shrink-0 rounded-full" />
          ) : (
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent/20 text-base font-semibold text-accent">
              {initial}
            </div>
          )}
          <div className="min-w-0 flex-1">
            {editingName ? (
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  aria-label="Contact name"
                  value={editNameValue}
                  onChange={(e) => setEditNameValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleSaveEditName();
                    if (e.key === "Escape") setEditingName(false);
                  }}
                  autoFocus
                  className="min-w-0 flex-1 rounded border border-border-primary bg-bg-primary px-1.5 py-0.5 text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent"
                />
                <Tooltip content="Save name"><button
                  onClick={handleSaveEditName}
                  aria-label="Save name"
                  className="p-0.5 text-success transition-colors hover:text-success/80"
                >
                  <Check size={14} />
                </button></Tooltip>
              </div>
            ) : (
              <div className="flex items-center gap-1 text-sm font-medium text-text-primary">
                <span className="truncate">{displayName}</span>
                <AuthBadge authResults={authResults} />
              </div>
            )}
            <div className="truncate text-xs text-text-tertiary">{email}</div>
          </div>
        </div>

        {/* What to do with them */}
        <div className="-ml-1.5 mt-2 flex items-center gap-0.5">
          <Tooltip content="Send email"><button onClick={handleCompose} aria-label="Send email" className={actionClass}>
            <Send size={15} />
          </button></Tooltip>
          <Tooltip content={copyFeedback ? "Copied!" : "Copy email"}><button onClick={handleCopyEmail} aria-label="Copy email" className={actionClass}>
            {copyFeedback ? <Check size={15} className="text-success" /> : <Copy size={15} />}
          </button></Tooltip>
          <Tooltip content={isVip ? "Remove VIP" : "Mark as VIP"}><button
            onClick={handleToggleVip}
            aria-label={isVip ? "Remove VIP" : "Mark as VIP"}
            className={isVip ? `${actionClass} text-warning hover:text-warning/80` : actionClass}
          >
            <Star size={15} fill={isVip ? "currentColor" : "none"} />
          </button></Tooltip>
          {!contact ? (
            <Tooltip content="Add to contacts"><button onClick={handleAddContact} aria-label="Add to contacts" className={actionClass}>
              <UserPlus size={15} />
            </button></Tooltip>
          ) : addedFeedback ? (
            <span role="status" className="flex items-center gap-1 px-1.5 text-xs text-success"><Check size={13} />Added</span>
          ) : !editingName && (
            <Tooltip content="Edit name"><button onClick={handleStartEditName} aria-label="Edit name" className={actionClass}>
              <PenLine size={15} />
            </button></Tooltip>
          )}
        </div>

        {facts && <p className="mt-1.5 text-[0.6875rem] leading-4 text-text-tertiary">{facts}</p>}
      </div>

      {tasks}

      {/* Files across all messages of the open thread */}
      {threadId && <ThreadFilesSection accountId={accountId} threadId={threadId} />}

      {(recentThreads.length > 0 || canOpenPeople()) && (
        <DetailsSection id="conversations" title="Conversations">
          <div className="-mx-2">
              {recentThreads.map((thread) => (
                <button
                  key={thread.thread_id}
                  onClick={() => handleThreadClick(thread.thread_id)}
                  aria-current={thread.thread_id === threadId || undefined}
                  className={`block w-full text-left px-2 py-1.5 text-xs rounded hover:bg-bg-hover transition-colors group ${thread.thread_id === threadId ? "bg-bg-selected" : ""}`}
                >
                  <div className="text-text-secondary group-hover:text-text-primary truncate">
                    {thread.subject ?? "(No subject)"}
                  </div>
                  {thread.last_message_at && (
                    <div className="text-text-tertiary text-[0.625rem] mt-0.5">
                      {formatRelativeDate(thread.last_message_at)}
                    </div>
                  )}
                </button>
              ))}
            {/* Everything they sent, as one thread */}
            {canOpenPeople() && (
              <button
                onClick={() => navigateToPeople([email])}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary"
              >
                <Mail size={12} className="shrink-0 text-text-tertiary" />
                <span className="truncate">All emails from this sender</span>
              </button>
            )}
            {canOpenPeople() && domain && !PUBLIC_DOMAINS.has(domain.toLowerCase()) && (
              <button
                onClick={() => navigateToPeople([domain])}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary"
              >
                <Building2 size={12} className="shrink-0 text-text-tertiary" />
                <span className="truncate">All emails from @{domain}</span>
              </button>
            )}
          </div>
        </DetailsSection>
      )}

      {otherFiles.length > 0 && (
        <DetailsSection id="shared-files" title="Shared files" count={otherFiles.length}>
          <div className="-mx-2">
              {otherFiles.map((att) => {
                const dbAtt = toDbAttachment(att);
                return (
                  <div
                    key={att.id}
                    className="flex items-center gap-2 px-2 py-1.5 text-xs rounded hover:bg-bg-hover transition-colors group"
                  >
                    <Tooltip content={att.gmail_attachment_id ? "Preview" : "File content not available"}><button
                      onClick={async () => {
                        const idx = openableFiles.findIndex((f) => f.id === att.id);
                        if (idx < 0) return;
                        // Quick Look on macOS with all shared files
                        // (←/→ moves through them); in-app preview as fallback
                        try {
                          if (
                            await quickLookAttachments(
                              openableFiles.map((f) => attachmentRef(f.account_id, f)),
                              idx,
                            )
                          ) {
                            return;
                          }
                        } catch (err) {
                          console.error("Failed to open attachment:", err);
                        }
                        setFilePreviewIndex(idx);
                      }}
                      disabled={!att.gmail_attachment_id}

                      className="flex items-center gap-2 min-w-0 flex-1 text-left disabled:cursor-default"
                    >
                      <span className="shrink-0">{getFileIcon(att.mime_type)}</span>
                      <div className="min-w-0 flex-1">
                        <div className="text-text-secondary truncate">{att.filename}</div>
                        <div className="text-text-tertiary text-[0.625rem]">
                          {att.size != null && formatFileSize(att.size)}
                          {att.size != null && " \u00B7 "}
                          {formatRelativeDate(att.date)}
                        </div>
                      </div>
                    </button></Tooltip>
                    {/* A file is only ever half the story — the mail it came
                        in usually says why it was sent */}
                    <Tooltip content="Open the email this file came in"><button
                      onClick={() => handleThreadClick(att.thread_id)}

                      className="p-1 text-text-tertiary hover:text-accent opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-colors"
                    >
                      <Mail size={12} />
                    </button></Tooltip>
                    <AttachmentSaveButton
                      accountId={att.account_id}
                      attachment={dbAtt}
                      size={12}
                      className="p-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                    />
                  </div>
                );
              })}
          </div>
        </DetailsSection>
      )}

      {filePreviewIndex !== null && openableFiles.length > 0 && (
        <AttachmentPreview
          attachments={openableFiles}
          startIndex={filePreviewIndex}
          onClose={() => setFilePreviewIndex(null)}
        />
      )}

      {contact && (
        <DetailsSection id="notes" title="Notes">
          <textarea
            value={notes}
            onChange={(e) => handleNotesChange(e.target.value)}
            onBlur={handleNotesBlur}
            placeholder="Add a note..."
            rows={3}
            className="w-full resize-y rounded-md border border-border-primary bg-bg-primary px-2 py-1.5 text-xs text-text-secondary placeholder:text-text-tertiary focus:outline-none focus:ring-1 focus:ring-accent"
          />
        </DetailsSection>
      )}

      {sameDomainContacts.length > 0 && domain && (
        <DetailsSection id="same-domain" title={`Others at @${domain}`} count={sameDomainContacts.length}>
          <div className="-mx-2">
              {sameDomainContacts.map((c) => (
                <div
                  key={c.email}
                  className="flex items-center gap-2 px-2 py-1.5 text-xs rounded hover:bg-bg-hover transition-colors"
                >
                  {c.avatar_url ? (
                    <img src={c.avatar_url} alt="" className="w-5 h-5 rounded-full shrink-0" />
                  ) : (
                    <div className="w-5 h-5 rounded-full bg-accent/20 text-accent flex items-center justify-center text-[0.5rem] font-semibold shrink-0">
                      {(c.display_name?.[0] ?? c.email[0] ?? "?").toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="text-text-secondary truncate">
                      {c.display_name ?? c.email.split("@")[0]}
                    </div>
                    <div className="text-text-tertiary text-[0.625rem] truncate">{c.email}</div>
                  </div>
                </div>
              ))}
          </div>
        </DetailsSection>
      )}
    </div>
  );
}
