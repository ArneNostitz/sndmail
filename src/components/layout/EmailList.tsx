import { useEffect, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { CSSTransition } from "react-transition-group";
import { ThreadCard } from "../email/ThreadCard";
import { CategoryTabs } from "../email/CategoryTabs";
import { EmailListSkeleton } from "../ui/Skeleton";
import { useThreadStore, type Thread } from "@/stores/threadStore";
import { findThread } from "@/stores/threadLookup";
import { useAccountStore, listedAccountIds } from "@/stores/accountStore";
import { collectOwnAddresses } from "@/services/accounts/ownAddresses";
import { isSentByMe } from "@/services/accounts/sentByMe";
import { useUIStore } from "@/stores/uiStore";
import { useActiveLabel, useSelectedThreadId, useActiveCategory } from "@/hooks/useRouteNavigation";
import { navigateToThread, navigateToLabel, getSelectedThreadId } from "@/router/navigate";
import { getThreadsForAccounts, getThreadsForCategoryAcrossAccounts, getThreadsByIds, mergeThreads, NO_LIMIT } from "@/services/db/threads";
import { getCategoriesForThreads, getCategoryUnreadCounts } from "@/services/db/threadCategories";
import { getTaskThreadIds, getReminderThreadIds } from "@/services/db/tasks";
import { getBundleRules, getHeldThreadIds, getBundleSummaries, type DbBundleRule } from "@/services/db/bundleRules";
import { getGmailClient } from "@/services/gmail/tokenManager";
import { archiveThread, spamThread, runBulkAction, type BulkTarget } from "@/services/emailActions";
import { parseSearchQuery, searchedSenders, senderQuery } from "@/services/search/searchParser";
import { useAltKey } from "@/hooks/useAltKey";
import { deleteAllFromSender, deleteConversations } from "@/services/deleteMail";
import { useLabelStore } from "@/stores/labelStore";
import { useSmartFolderStore } from "@/stores/smartFolderStore";
import { useContextMenuStore } from "@/stores/contextMenuStore";
import { useComposerStore } from "@/stores/composerStore";
import { getMessagesForThread } from "@/services/db/messages";
import { getSmartFolderSearchQuery, mapSmartFolderRows, type SmartFolderRow } from "@/services/search/smartFolderQuery";
import { getDb } from "@/services/db/connection";
import { Archive, Trash2, X, Ban, Filter, ChevronRight, Package, FolderSearch, UserSearch, MailMinus, Check, AlertCircle, Merge } from "lucide-react";
import { getLabelsForThreadPage } from "@/services/db/threads";
import { EmptyState } from "../ui/EmptyState";
import {
  InboxClearIllustration,
  NoSearchResultsIllustration,
  NoAccountIllustration,
  GenericEmptyIllustration,
} from "../ui/illustrations";
import { getListSearchTerms } from "@/utils/searchHighlight";

import { Tooltip } from "@/components/ui/Tooltip";
import { ARCHIVE_NOTE, SPAM_NOTE, moveNote } from "@/utils/rowNote";
import { undoable } from "@/services/undo";
import { useUndoStore } from "@/stores/undoStore";
import { reportError } from "@/stores/toastStore";
/** A large folder shows this many rows at once, and all of them right after. */
const FIRST_ROWS = 200;
/** Rows kept ready above and below the part in view. */
const OVERSCAN = 10;
/** The first rows fade in one after another for this long after a view opens. */
const ENTER_MS = 1000;
/** Until a row has been measured. */
const ROW_HEIGHT = { compact: 68, default: 90, spacious: 94 };

type ListItem =
  | { kind: "bundle"; key: string; rule: DbBundleRule }
  | { kind: "thread"; key: string; thread: Thread; bundle?: string; divider: boolean };

// Map sidebar labels to Gmail label IDs. An array is one list drawn from
// several labels — the combined view reads a correspondence in order rather
// than making the user alternate between Inbox and Sent.
const LABEL_MAP: Record<string, string | string[]> = {
  inbox: "INBOX",
  conversations: ["INBOX", "SENT"],
  starred: "STARRED",
  sent: "SENT",
  drafts: "DRAFT",
  trash: "TRASH",
  spam: "SPAM",
  snoozed: "SNOOZED",
  all: "", // no filter
};

export function EmailList({ width, listRef }: { width?: number; listRef?: React.Ref<HTMLDivElement> }) {
  const threads = useThreadStore((s) => s.threads);
  const selectedThreadId = useSelectedThreadId();
  const selectedThreadIds = useThreadStore((s) => s.selectedThreadIds);
  const isLoading = useThreadStore((s) => s.isLoading);
  const setThreads = useThreadStore((s) => s.setThreads);
  const setLoading = useThreadStore((s) => s.setLoading);
  const clearMultiSelect = useThreadStore((s) => s.clearMultiSelect);
  const selectAll = useThreadStore((s) => s.selectAll);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const accounts = useAccountStore((s) => s.accounts);
  const unifiedInbox = useAccountStore((s) => s.unifiedInbox);
  // Which mailboxes this list draws from — every active one when unified.
  const accountIds = useMemo(
    () => listedAccountIds({ accounts, activeAccountId, unifiedInbox }),
    [accounts, activeAccountId, unifiedInbox],
  );
  const accountScopeKey = accountIds.join(",");

  // Addresses belonging to the user, so the list can show who replied rather
  // than the user's own address on threads they started.
  const [ownAddresses, setOwnAddresses] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    collectOwnAddresses(accounts, accountIds).then((addresses) => {
      if (!cancelled) setOwnAddresses(addresses);
    });
    return () => { cancelled = true; };
  }, [accounts, accountScopeKey]);
  const ownAddressKey = ownAddresses.join(",");
  const activeLabel = useActiveLabel();
  const readFilter = useUIStore((s) => s.readFilter);
  const setReadFilter = useUIStore((s) => s.setReadFilter);
  const readingPanePosition = useUIStore((s) => s.readingPanePosition);
  const userLabels = useLabelStore((s) => s.labels);
  const smartFolders = useSmartFolderStore((s) => s.folders);

  // Detect smart folder mode
  const isSmartFolder = activeLabel.startsWith("smart-folder:");
  const smartFolderId = isSmartFolder ? activeLabel.replace("smart-folder:", "") : null;
  const activeSmartFolder = smartFolderId ? smartFolders.find((f) => f.id === smartFolderId) ?? null : null;

  const inboxViewMode = useUIStore((s) => s.inboxViewMode);
  const routerCategory = useActiveCategory();

  // In split mode, use the router's category; in unified mode, always use "All"
  const activeCategory = inboxViewMode === "split" ? routerCategory : "All";
  const setActiveCategory = inboxViewMode === "split"
    ? (cat: string) => navigateToLabel("inbox", { category: cat })
    : () => {};

  // A folder shows its first rows while the rest is on its way
  const [loadingRest, setLoadingRest] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [categoryMap, setCategoryMap] = useState<Map<string, string>>(() => new Map());
  const [categoryUnreadCounts, setCategoryUnreadCounts] = useState<Map<string, number>>(() => new Map());
  const [followUpThreadIds, setFollowUpThreadIds] = useState<Set<string>>(() => new Set());
  const [taskThreadIds, setTaskThreadIds] = useState<Set<string>>(() => new Set());
  const [bundleRules, setBundleRules] = useState<DbBundleRule[]>([]);
  const [heldThreadIds, setHeldThreadIds] = useState<Set<string>>(() => new Set());
  const [expandedBundles, setExpandedBundles] = useState<Set<string>>(() => new Set());
  const [bundleSummaries, setBundleSummaries] = useState<Map<string, { count: number; latestSubject: string | null; latestSender: string | null }>>(() => new Map());
  const [inboxFocus, setInboxFocus] = useState<"all" | "important">("all");

  const openMenu = useContextMenuStore((s) => s.openMenu);
  const multiSelectCount = selectedThreadIds.size;

  const openComposer = useComposerStore((s) => s.openComposer);
  const multiSelectBarRef = useRef<HTMLDivElement>(null);

  // Quick actions next to the search box, acting on the selected thread
  const selectedThread = useThreadStore((s) =>
    selectedThreadId ? findThread(s, selectedThreadId) ?? null : null,
  );
  const [unsubStatus, setUnsubStatus] = useState<"idle" | "loading" | "done" | "failed" | "none">("idle");
  const unsubResetRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // A different selection means a different unsubscribe target
  useEffect(() => {
    setUnsubStatus("idle");
    if (unsubResetRef.current) clearTimeout(unsubResetRef.current);
  }, [selectedThreadId]);

  const handleQuickUnsubscribe = useCallback(async () => {
    if (!selectedThread || unsubStatus === "loading" || unsubStatus === "done") return;
    const threadAccountId = selectedThread.accountId || activeAccountId;
    if (!threadAccountId) return;

    setUnsubStatus("loading");
    try {
      const messages = await getMessagesForThread(threadAccountId, selectedThread.id);
      const target = [...messages].reverse().find((m) => m.list_unsubscribe);
      if (!target?.list_unsubscribe) {
        setUnsubStatus("none");
        unsubResetRef.current = setTimeout(() => setUnsubStatus("idle"), 2500);
        return;
      }
      const { executeUnsubscribe } = await import("@/services/unsubscribe/unsubscribeManager");
      const result = await executeUnsubscribe(
        threadAccountId,
        selectedThread.id,
        target.from_address ?? "unknown",
        target.from_name,
        target.list_unsubscribe,
        target.list_unsubscribe_post,
      );
      setUnsubStatus(result.success ? "done" : "failed");
    } catch (err) {
      console.error("Quick unsubscribe failed:", err);
      setUnsubStatus("failed");
    }
  }, [selectedThread, activeAccountId, unsubStatus]);

  const handleThreadContextMenu = useCallback((e: React.MouseEvent, threadId: string) => {
    e.preventDefault();
    openMenu("thread", { x: e.clientX, y: e.clientY }, { threadId });
  }, [openMenu]);

  const handleDraftClick = useCallback(async (thread: Thread) => {
    // In the unified list each thread belongs to its own mailbox
    const threadAccountId = thread.accountId || activeAccountId;
    if (!threadAccountId) return;
    try {
      const messages = await getMessagesForThread(threadAccountId, thread.id);
      // Get the last message (the draft)
      const draftMsg = messages[messages.length - 1];
      if (!draftMsg) return;

      // Look up the Gmail draft ID so auto-save can update the existing draft
      let draftId: string | null = null;
      const isImap =
        useAccountStore.getState().accounts.find((a) => a.id === threadAccountId)?.provider === "imap";
      if (isImap) draftId = draftMsg.id;
      else try {
        const client = await getGmailClient(threadAccountId);
        const drafts = await client.listDrafts();
        const match = drafts.find((d) => d.message.id === draftMsg.id);
        if (match) draftId = match.id;
      } catch {
        // If we can't get draft ID, composer will create a new draft on save
      }

      const to = draftMsg.to_addresses
        ? draftMsg.to_addresses.split(",").map((a) => a.trim()).filter(Boolean)
        : [];
      const cc = draftMsg.cc_addresses
        ? draftMsg.cc_addresses.split(",").map((a) => a.trim()).filter(Boolean)
        : [];
      const bcc = draftMsg.bcc_addresses
        ? draftMsg.bcc_addresses.split(",").map((a) => a.trim()).filter(Boolean)
        : [];

      // A reply stays a reply, or it would be sent without its threading headers
      const bare = (id: string | null) => id?.trim().replace(/^<|>$/g, "");
      const original = draftMsg.in_reply_to_header
        ? messages.find((m) => m.message_id_header && bare(m.message_id_header) === bare(draftMsg.in_reply_to_header))
        : undefined;

      openComposer({
        mode: original ? "reply" : "new",
        inReplyToMessageId: original?.id ?? null,
        to,
        cc,
        bcc,
        subject: draftMsg.subject ?? "",
        bodyHtml: draftMsg.body_html ?? draftMsg.body_text ?? "",
        threadId: thread.id,
        draftId,
        // Reopen the draft in the mailbox that holds it, under the identity it
        // was written from
        accountId: threadAccountId,
        fromEmail: draftMsg.from_address,
      });
    } catch (err) {
      console.error("Failed to open draft:", err);
    }
  }, [activeAccountId, openComposer]);

  const handleThreadClick = useCallback((thread: Thread) => {
    // Choosing from the list means following this thread's sender again
    useUIStore.getState().clearPinnedContact();
    if (activeLabel === "drafts") {
      handleDraftClick(thread);
    } else {
      useThreadStore.getState().cacheThread(thread);
      navigateToThread(thread.id);
    }
  }, [activeLabel, handleDraftClick]);

  // A selection can span mailboxes in a unified list, so each thread goes
  // through its own account — and through emailActions, which handles the
  // optimistic row removal, the local DB write and the offline queue.
  const accountForThread = useCallback(
    (id: string): string | null =>
      findThread(useThreadStore.getState(), id)?.accountId ?? activeAccountId,
    [activeAccountId],
  );

  const threadById = useCallback(
    (id: string): Thread | undefined =>
      findThread(useThreadStore.getState(), id),
    [],
  );

  // The selection as (account, thread) pairs — a unified list spans mailboxes
  const selectedTargets = useCallback((): BulkTarget[] => {
    const targets: BulkTarget[] = [];
    for (const threadId of useThreadStore.getState().selectedThreadIds) {
      const accountId = accountForThread(threadId);
      if (accountId) targets.push({ accountId, threadId });
    }
    return targets;
  }, [accountForThread]);

  const handleBulkDelete = (e: React.MouseEvent) =>
    deleteConversations(selectedTargets(), { whole: e.altKey });

  const handleBulkArchive = async () => {
    if (multiSelectCount === 0) return;
    const targets = selectedTargets();
    clearMultiSelect();
    const undo = undoable(ARCHIVE_NOTE, targets.length);
    await runBulkAction(
      targets,
      ({ accountId, threadId }) => archiveThread(accountId, threadId, [], undo),
      { removes: ARCHIVE_NOTE },
    );
  };

  // Fold the selected conversations into the oldest of them. Same mailbox
  // only: a thread id, a draft and a send-as address are valid in exactly one
  // account, so a merged row spanning two would break every action on it.
  const mergeableAccountId = useMemo(() => {
    if (multiSelectCount < 2) return null;
    const accountIds = new Set(
      [...selectedThreadIds].map((id) => accountForThread(id)).filter(Boolean),
    );
    return accountIds.size === 1 ? ([...accountIds][0] as string) : null;
  }, [selectedThreadIds, multiSelectCount, accountForThread]);

  const handleMerge = async () => {
    if (!mergeableAccountId) return;
    const ids = [...selectedThreadIds];
    // The oldest keeps the row: a conversation is named by how it started
    const ordered = ids
      .map((id) => threadById(id))
      .filter((t): t is Thread => !!t)
      .sort((a, b) => a.lastMessageAt - b.lastMessageAt);
    const target = ordered[0];
    if (!target) return;
    try {
      await mergeThreads(mergeableAccountId, target.id, ids);
      clearMultiSelect();
      await refreshThreads();
      navigateToThread(target.id);
    } catch (err) {
      console.error("Failed to merge conversations:", err);
    }
  };

  const handleBulkSpam = async () => {
    if (multiSelectCount === 0) return;
    const targets = selectedTargets();
    const isSpamView = activeLabel === "spam";
    clearMultiSelect();
    const note = isSpamView ? moveNote("INBOX") : SPAM_NOTE;
    const undo = undoable(note, targets.length);
    await runBulkAction(
      targets,
      ({ accountId, threadId }) => spamThread(accountId, threadId, [], !isSpamView, undo),
      { removes: note },
    );
  };

  const searchThreadIds = useThreadStore((s) => s.searchThreadIds);
  const searchQuery = useThreadStore((s) => s.searchQuery);
  const searchMatches = useThreadStore((s) => s.searchMatches);
  const searchIncomplete = useThreadStore((s) => s.searchIncomplete);
  const searchHighlightTerms = useMemo(
    () => getListSearchTerms(searchQuery),
    [searchQuery],
  );

  const ownAddressSet = useMemo(
    () => new Set(ownAddresses.map((a) => a.toLowerCase())),
    [ownAddressKey], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const mapDbThreads = useCallback(async (dbThreads: Awaited<ReturnType<typeof getThreadsForAccounts>>): Promise<Thread[]> => {
    const pageLabels = await getLabelsForThreadPage(dbThreads);
    return Promise.all(
      dbThreads.map(async (t) => {
        const labelIds = pageLabels.get(JSON.stringify([t.account_id, t.id])) ?? [];
        return {
          id: t.id,
          accountId: t.account_id,
          subject: t.subject,
          snippet: t.trashed_snippet ?? (activeLabel === "inbox" && t.peer_address
            ? (t.peer_snippet ?? null)
            : t.snippet),
          // Inbox rows show the same outside-message date used for inbox
          // ordering. Other folders and mixed INBOX/SENT views keep the latest
          // message date from the thread itself.
          lastMessageAt: t.trashed_at ?? (activeLabel === "inbox"
            ? (t.peer_message_at ?? t.inbox_message_at)
            : undefined) ?? t.last_message_at ?? 0,
          messageCount: t.message_count,
          isRead: t.is_read === 1,
          isStarred: t.is_starred === 1,
          isPinned: t.is_pinned === 1,
          isMuted: t.is_muted === 1,
          hasAttachments: t.has_attachments === 1,
          labelIds,
          // Prefer whoever replied over the user's own address on a thread
          // they started — the peer is null only when nobody else has written
          fromName: t.peer_address ? (t.peer_name ?? null) : t.from_name,
          fromAddress: t.peer_address ?? t.from_address,
          lastFromMe: isSentByMe(
            { from_address: t.from_address, sent_by_me: t.last_sent_by_me },
            ownAddressSet,
          ),
        };
      }),
    );
  }, [ownAddressSet, activeLabel, activeCategory]);

  // Search hits can live anywhere in the mailbox, so they are loaded straight
  // from the DB — filtering the currently loaded label page would hide every
  // hit outside it.
  const [searchResults, setSearchResults] = useState<{ query: string; ids: Set<string>; threads: Thread[] } | null>(null);
  const cachedThreads = useThreadStore((s) => s.cachedThreads);
  useEffect(() => {
    if (searchThreadIds === null) {
      setSearchResults(null);
      return;
    }
    let cancelled = false;
    const query = useThreadStore.getState().searchQuery;
    (async () => {
      try {
        const rows = await getThreadsByIds(accountIds, [...searchThreadIds], ownAddresses);
        const mapped = await mapDbThreads(rows);
        const order = new Map([...searchThreadIds].map((id, index) => [id, index]));
        mapped.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
        if (cancelled) return;
        // Cache each result so opening one outside the current label works
        useThreadStore.getState().cacheThreads(mapped);
        setSearchResults({ query, ids: searchThreadIds, threads: mapped });
      } catch (err) {
        console.error("Failed to load search results:", err);
        if (!cancelled) setSearchResults({ query, ids: searchThreadIds, threads: [] });
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchThreadIds, accountScopeKey, ownAddressKey, mapDbThreads]);

  // A sender search lists emails, so each row shows the one that was found.
  // The conversation's own row can carry somebody else's name and text.
  const showHits = searchThreadIds !== null && !!parseSearchQuery(searchQuery).from;
  const showHit = useCallback((thread: Thread): Thread => {
    const hit = showHits ? searchMatches.get(thread.id)?.hit : undefined;
    if (!hit) return thread;
    return {
      ...thread,
      fromName: hit.fromName,
      fromAddress: hit.fromAddress,
      snippet: hit.snippet,
      lastMessageAt: hit.date,
      lastFromMe: isSentByMe({ from_address: hit.fromAddress, sent_by_me: hit.sentByMe }, ownAddressSet),
    };
  }, [showHits, searchMatches, ownAddressSet]);

  const hiddenThreadIds = useUndoStore((s) => s.hiddenThreadIds);
  const filteredThreads = useMemo(() => {
    // Deleted for good but still open to undo: gone here, not yet from the database
    const notHidden = (rows: Thread[]) => {
      if (hiddenThreadIds.size === 0 || (activeLabel !== "trash" && activeLabel !== "drafts")) return rows;
      const { removingThreadIds } = useThreadStore.getState();
      return rows.filter((t) => !hiddenThreadIds.has(t.id) || removingThreadIds.has(t.id));
    };
    if (searchThreadIds !== null) {
      // Never display results belonging to an older query while loading. The
      // same query runs again after every sync, though, and emptying the list
      // for that moment threw away the selection made in it.
      if (searchResults?.query !== searchQuery) return [];
      return notHidden(searchResults.threads)
        .filter((t) => searchThreadIds.has(t.id))
        .map((t) => {
          // The cache follows read, star and pin changes; the results do not
          const cached = cachedThreads.get(t.id);
          return showHit(cached?.accountId === t.accountId ? cached : t);
        });
    }
    let filtered = threads;
    // Apply read filter. The open mail stays until the user moves on: opening
    // it marks it read, and dropping its row then lost the place in the list.
    if (readFilter === "unread") filtered = filtered.filter((t) => !t.isRead || t.id === selectedThreadId);
    else if (readFilter === "read") filtered = filtered.filter((t) => t.isRead || t.id === selectedThreadId);
    // The top-level inbox choice is deliberately simple: everything, or the
    // conversations the user marked as worth holding on to.
    if (activeLabel === "inbox" && inboxFocus === "important") {
      filtered = filtered.filter((t) => t.isPinned || t.isStarred);
    }
    // Category filtering is now server-side (Phase 4) — no client-side filter needed
    return notHidden(filtered);
  }, [threads, readFilter, selectedThreadId, searchThreadIds, searchQuery, searchResults, cachedThreads, activeLabel, inboxFocus, hiddenThreadIds, showHit]);

  // Pre-compute bundled category Set for O(1) lookups in filter
  const bundledCategorySet = useMemo(
    () => new Set(bundleRules.map((r) => r.category)),
    [bundleRules],
  );

  // Memoize visible threads (excludes bundled/held threads in "All" inbox view)
  const visibleThreads = useMemo(() => {
    // Search results are not a mailbox view — never hide hits behind bundles
    if (searchThreadIds !== null) return filteredThreads;
    if (activeLabel !== "inbox" || activeCategory !== "All") return filteredThreads;
    return filteredThreads.filter((t) => {
      const cat = categoryMap.get(t.id);
      if (cat && bundledCategorySet.has(cat)) return false;
      if (heldThreadIds.has(t.id)) return false;
      return true;
    });
  }, [filteredThreads, searchThreadIds, activeLabel, activeCategory, categoryMap, bundledCategorySet, heldThreadIds]);

  // Whose mail the sender button is about: everyone in the ticked rows, else
  // everyone in the sender search on screen, else the open row. A row in a
  // sender search does not always go by the sender of the conversation.
  const senders = useMemo(() => {
    const rows = selectedThreadIds.size > 0
      ? visibleThreads.filter((t) => selectedThreadIds.has(t.id))
      : [visibleThreads.find((t) => t.id === selectedThreadId) ?? selectedThread];
    const searched = selectedThreadIds.size === 0 && searchThreadIds !== null ? searchedSenders(searchQuery) : [];
    if (searched.length > 0) return searched;
    return [...new Set(rows.map((t) => t?.fromAddress?.trim().toLowerCase()).filter((a): a is string => !!a))];
  }, [visibleThreads, selectedThreadIds, selectedThreadId, selectedThread, searchThreadIds, searchQuery]);
  const senderNames = senders.length > 1 ? `${senders.length} senders` : senders[0];
  const showsSenders = senders.length > 0 && searchQuery === senderQuery(senders);

  const altHeld = useAltKey();
  const deletesSender = altHeld && senders.length > 0;

  const handleShowAllFromSender = useCallback(async (e: React.MouseEvent) => {
    if (senders.length === 0) return;
    if (e.altKey) {
      await deleteAllFromSender(senders, accountIds);
      return;
    }
    const query = senderQuery(senders);
    const { searchQuery, setSearch, setSearchScope, clearSearch } = useThreadStore.getState();
    // Clicking again reverses the search and returns to the mailbox view
    if (searchQuery === query) {
      clearSearch();
      return;
    }
    // Always the folder on screen, whatever an earlier search was set to
    setSearchScope("current");
    setSearch(query, new Set());
  }, [senders, accountIds]);

  // Selection is made against what is on screen, so the store has to know
  // which rows those are — search hits and filtered views included
  const setVisibleThreadIds = useThreadStore((s) => s.setVisibleThreadIds);
  const visibleIdKey = useMemo(() => visibleThreads.map((t) => t.id).join(","), [visibleThreads]);
  const listIncomplete = searchThreadIds !== null
    ? searchIncomplete || searchResults?.ids !== searchThreadIds
    : loadingRest;
  useEffect(() => {
    setVisibleThreadIds(visibleIdKey ? visibleIdKey.split(",") : [], listIncomplete);
  }, [visibleIdKey, listIncomplete, setVisibleThreadIds]);

  const clearSearch = useThreadStore((s) => s.clearSearch);

  // A search survives every background reload. Only moving to another view
  // ends it — sync finishes every 60s and used to wipe the box mid-read.
  useEffect(() => {
    clearSearch();
  }, [accountScopeKey, activeLabel, activeCategory, clearSearch]);

  // Fetch the current view, newest first: the first rows or all of them.
  const fetchRows = useCallback(async (limit: number): Promise<Thread[]> => {
    if (accountIds.length === 0) return [];

    // Smart folder query path — smart folders are saved per account, so this
    // view stays scoped to the active one even in the unified list.
    if (isSmartFolder && activeSmartFolder && activeAccountId) {
      const { sql, params } = getSmartFolderSearchQuery(
        activeSmartFolder.query,
        activeAccountId,
        NO_LIMIT,
      );
      const db = await getDb();
      const rows = await db.select<SmartFolderRow[]>(sql, params);
      return mapSmartFolderRows(rows);
    }

    let dbThreads;
    // Server-side category filtering for inbox
    if (activeLabel === "inbox" && activeCategory !== "All") {
      dbThreads = await getThreadsForCategoryAcrossAccounts(
        accountIds,
        activeCategory,
        limit,
        0,
        ownAddresses,
      );
    } else {
      const gmailLabelId = LABEL_MAP[activeLabel] ?? activeLabel;
      dbThreads = await getThreadsForAccounts(
        // A user label exists in the sidebar's mailbox only; its id can name
        // another label elsewhere
        LABEL_MAP[activeLabel] === undefined && activeAccountId ? [activeAccountId] : accountIds,
        gmailLabelId.length === 0 ? undefined : gmailLabelId,
        limit,
        0,
        ownAddresses,
      );
    }

    return mapDbThreads(dbThreads);
  }, [accountIds, activeAccountId, activeLabel, activeCategory, isSmartFolder, activeSmartFolder, ownAddresses, ownAddressKey, mapDbThreads]);

  // Counts list loads, so an answer that arrives after the user moved to
  // another view is dropped instead of filling that view with the old one.
  const loadIdRef = useRef(0);

  /**
   * Load the view, whole. `refresh` reloads it in place and keeps the rows it
   * has until then.
   */
  const loadThreads = useCallback(async (refresh = false) => {
    const loadId = ++loadIdRef.current;
    const stale = () => loadId !== loadIdRef.current;
    setLoading(true);
    try {
      if (!refresh) {
        setLoadingRest(true);
        const first = await fetchRows(FIRST_ROWS);
        if (stale()) return;
        setThreads(first);
        if (first.length < FIRST_ROWS || isSmartFolder) return;
      }
      const rows = await fetchRows(NO_LIMIT);
      if (stale()) return;
      if (refresh && isSmartFolder) {
        // A folder of unread mail no longer matches the mail being read. It
        // stays while it is open, or the place in the list would be lost.
        const openId = getSelectedThreadId();
        const open = useThreadStore.getState().threads.find((t) => t.id === openId);
        if (open && !rows.some((t) => t.id === open.id)) {
          const at = rows.findIndex((t) => t.lastMessageAt < open.lastMessageAt);
          rows.splice(at === -1 ? rows.length : at, 0, open);
        }
      }
      setThreads(rows);
    } catch (err) {
      reportError("Could not load this folder", err);
    } finally {
      if (!stale()) {
        setLoading(false);
        setLoadingRest(false);
      }
    }
  }, [fetchRows, isSmartFolder, setThreads, setLoading]);

  // Reloads can come faster than a large folder loads. One runs at a time and
  // one more waits, for whatever view is on screen by then.
  const latestLoad = useRef(loadThreads);
  latestLoad.current = loadThreads;
  const running = useRef<Promise<void> | null>(null);
  const queued = useRef<Promise<void> | null>(null);
  const refreshThreads = useCallback((): Promise<void> => {
    if (queued.current) return queued.current;
    const run = () => {
      queued.current = null;
      const load = latestLoad.current(true);
      running.current = load;
      void load.then(() => {
        if (running.current === load) running.current = null;
      });
      return load;
    };
    if (!running.current) return run();
    queued.current = running.current.then(run);
    return queued.current;
  }, []);

  useEffect(() => {
    loadThreads();
  }, [loadThreads]);

  // Stable thread ID key — only changes when the actual set of thread IDs changes, not on every array reference
  const threadIdKey = useMemo(() => threads.map((t) => t.id).join(","), [threads]);

  // Load all thread metadata (categories, unread counts, follow-ups, bundles) in one coordinated effect
  useEffect(() => {
    let cancelled = false;

    if (!activeAccountId) {
      setCategoryMap(new Map());
      setCategoryUnreadCounts(new Map());
      setFollowUpThreadIds(new Set());
      setTaskThreadIds(new Set());
      setBundleRules([]);
      setHeldThreadIds(new Set());
      setBundleSummaries(new Map());
      return;
    }

    const threadIds = threadIdKey ? threadIdKey.split(",") : [];
    const isInbox = activeLabel === "inbox";
    const isAllCategory = activeCategory === "All";

    const loadMetadata = async () => {
      try {
        // Build all promises based on current view
        const promises: Promise<void>[] = [];

        // Categories (only for inbox "All" tab with threads)
        if (isInbox && isAllCategory && threadIds.length > 0) {
          promises.push(
            getCategoriesForThreads(activeAccountId, threadIds).then((result) => {
              if (!cancelled) setCategoryMap(result);
            }),
          );
        } else {
          setCategoryMap(new Map());
        }

        // Unread counts (only for inbox)
        if (isInbox) {
          promises.push(
            getCategoryUnreadCounts(activeAccountId).then((result) => {
              if (!cancelled) setCategoryUnreadCounts(result);
            }),
          );
        } else {
          setCategoryUnreadCounts(new Map());
        }

        // Follow-up bells, read from the reminder tasks so a unified list
        // shows them for every mailbox rather than only the active one
        if (threadIds.length > 0) {
          promises.push(
            getReminderThreadIds(accountIds).then((result) => {
              if (!cancelled) setFollowUpThreadIds(result);
            }).catch(() => {
              if (!cancelled) setFollowUpThreadIds(new Set());
            }),
          );
        } else {
          setFollowUpThreadIds(new Set());
        }

        // Task indicators — threads with an open task linked
        if (threadIds.length > 0) {
          promises.push(
            getTaskThreadIds(accountIds, threadIds).then((result) => {
              if (!cancelled) setTaskThreadIds(result);
            }).catch(() => {
              if (!cancelled) setTaskThreadIds(new Set());
            }),
          );
        } else {
          setTaskThreadIds(new Set());
        }

        // Bundle rules + held threads (only for inbox)
        if (isInbox) {
          promises.push(
            getBundleRules(activeAccountId).then(async (rules) => {
              if (cancelled) return;
              const bundled = rules.filter((r) => r.is_bundled);
              setBundleRules(bundled);
              // Batch-fetch all summaries in 2 queries instead of 2N
              if (bundled.length > 0) {
                const summaries = await getBundleSummaries(activeAccountId, bundled.map((r) => r.category)).catch(() => new Map());
                if (!cancelled) setBundleSummaries(summaries);
              } else {
                if (!cancelled) setBundleSummaries(new Map());
              }
            }).catch(() => {
              if (!cancelled) setBundleRules([]);
            }),
          );
          promises.push(
            getHeldThreadIds(activeAccountId).then((result) => {
              if (!cancelled) setHeldThreadIds(result);
            }).catch(() => {
              if (!cancelled) setHeldThreadIds(new Set());
            }),
          );
        } else {
          setBundleRules([]);
          setHeldThreadIds(new Set());
          setBundleSummaries(new Map());
        }

        await Promise.all(promises);
      } catch (err) {
        console.error("Failed to load thread metadata:", err);
      }
    };

    loadMetadata();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadIdKey, activeLabel, activeCategory, activeAccountId, accountScopeKey]);

  // Everything that scrolls, one entry per row. Only the ones in view are in
  // the page, so a folder can be any length.
  const showsBundles = activeLabel === "inbox" && activeCategory === "All";
  const items = useMemo(() => {
    const list: ListItem[] = [];
    for (const rule of showsBundles ? bundleRules : []) {
      if (!bundleSummaries.get(rule.category)?.count) continue;
      list.push({ kind: "bundle", key: `bundle-${rule.category}`, rule });
      if (!expandedBundles.has(rule.category)) continue;
      for (const thread of filteredThreads) {
        if (categoryMap.get(thread.id) !== rule.category) continue;
        list.push({ kind: "thread", key: `bundled-${thread.id}`, thread, bundle: rule.category, divider: false });
      }
    }
    visibleThreads.forEach((thread, idx) => {
      list.push({
        kind: "thread",
        key: thread.id,
        thread,
        divider: idx > 0 && visibleThreads[idx - 1]!.isPinned && !thread.isPinned,
      });
    });
    return list;
  }, [showsBundles, bundleRules, bundleSummaries, expandedBundles, filteredThreads, categoryMap, visibleThreads]);

  const emailDensity = useUIStore((s) => s.emailDensity);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => ROW_HEIGHT[emailDensity],
    getItemKey: (index) => items[index]!.key,
    overscan: OVERSCAN,
    paddingStart: 6,
    paddingEnd: 6,
  });
  useEffect(() => virtualizer.measure(), [emailDensity, virtualizer]);

  // Each view starts at its top. Leaving a search goes back to where the
  // mailbox was, or with Escape to the mail that is open.
  const viewKey = JSON.stringify([accountScopeKey, activeLabel, activeCategory]);
  const inSearch = searchThreadIds !== null;
  const wasInSearch = useRef(inSearch);
  const mailboxTop = useRef(0);
  // Read before the results replace the rows, which can cut the list short
  if (inSearch && !wasInSearch.current) mailboxTop.current = scrollContainerRef.current?.scrollTop ?? 0;
  const enteredAt = useRef(0);
  useLayoutEffect(() => {
    mailboxTop.current = 0;
    enteredAt.current = Date.now();
    if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = 0;
  }, [viewKey]);
  useLayoutEffect(() => {
    if (inSearch === wasInSearch.current) return;
    wasInSearch.current = inSearch;
    const focusId = useThreadStore.getState().focusThreadIdOnSearchClear;
    useThreadStore.getState().setFocusThreadIdOnSearchClear(null);
    const focusAt = inSearch || !focusId ? -1 : items.findIndex((i) => i.key === focusId);
    if (focusAt !== -1) virtualizer.scrollToIndex(focusAt, { align: "center" });
    else virtualizer.scrollToOffset(inSearch ? 0 : mailboxTop.current);
  }, [inSearch, items, virtualizer]);
  useLayoutEffect(() => {
    if (inSearch && scrollContainerRef.current) scrollContainerRef.current.scrollTop = 0;
  }, [searchQuery]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-scroll into view the thread that was opened, or the row Shift+arrow
  // has reached (triggered by keyboard navigation)
  const selectionHeadId = useThreadStore((s) => s.selectionHeadId);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const scrollToThread = useCallback((id: string | null) => {
    const index = id ? itemsRef.current.findIndex((i) => i.kind === "thread" && i.thread.id === id) : -1;
    if (index !== -1) virtualizer.scrollToIndex(index, { align: "auto" });
  }, [virtualizer]);
  useEffect(() => scrollToThread(selectedThreadId), [selectedThreadId, scrollToThread]);
  useEffect(() => scrollToThread(selectionHeadId), [selectionHeadId, scrollToThread]);

  // Listen for sync completion to reload (debounced to avoid waterfall from multiple emitters)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const handler = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => refreshThreads(), 500);
    };
    window.addEventListener("sndmail-sync-done", handler);
    return () => {
      window.removeEventListener("sndmail-sync-done", handler);
      if (timer) clearTimeout(timer);
    };
  }, [refreshThreads]);

  // Sent-message persistence completes before this event. Refresh immediately
  // so a reply updates the row without the generic sync debounce.
  useEffect(() => {
    const handler = () => { void refreshThreads(); };
    window.addEventListener("sndmail-message-sent", handler);
    return () => window.removeEventListener("sndmail-message-sent", handler);
  }, [refreshThreads]);

  // A merge removes a row from every list it appeared in, undo brings one back
  useEffect(() => {
    const handler = () => { refreshThreads(); };
    window.addEventListener("sndmail-threads-merged", handler);
    window.addEventListener("sndmail-undone", handler);
    return () => {
      window.removeEventListener("sndmail-threads-merged", handler);
      window.removeEventListener("sndmail-undone", handler);
    };
  }, [refreshThreads]);

  // A long initial sync stores threads as it goes; surface them while it runs
  // rather than leaving the list empty. Skipped during a search, since reloading
  // the label view would drop the user's results mid-typing.
  useEffect(() => {
    const handler = () => {
      if (useThreadStore.getState().searchThreadIds !== null) return;
      refreshThreads();
    };
    window.addEventListener("sndmail-sync-progress", handler);
    return () => window.removeEventListener("sndmail-sync-progress", handler);
  }, [refreshThreads]);

  const renderBundle = (rule: DbBundleRule) => {
    const summary = bundleSummaries.get(rule.category);
    if (!summary) return null;
    const isExpanded = expandedBundles.has(rule.category);
    return (
    <button
      onClick={() => {
        setExpandedBundles((prev) => {
          const next = new Set(prev);
          if (next.has(rule.category)) next.delete(rule.category);
          else next.add(rule.category);
          return next;
        });
      }}
      className="w-full text-left px-4 py-3 border-b border-border-secondary hover:bg-bg-hover transition-colors flex items-center gap-3"
    >
      <div className="w-9 h-9 rounded-full bg-accent/15 flex items-center justify-center shrink-0">
        <Package size={16} className="text-accent" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-text-primary">
            {rule.category}
          </span>
          <span className="text-xs bg-accent/15 text-accent px-1.5 rounded-full">
            {summary.count}
          </span>
        </div>
        <span className="text-xs text-text-tertiary truncate block mt-0.5">
          {summary.latestSender && `${summary.latestSender}: `}{summary.latestSubject ?? ""}
        </span>
      </div>
      <ChevronRight
        size={14}
        className={`text-text-tertiary transition-transform shrink-0 ${isExpanded ? "rotate-90" : ""}`}
      />
    </button>
    );
  };

  return (
    <div
      ref={listRef}
      className={`flex flex-col bg-bg-primary ${
        readingPanePosition === "right"
          ? "min-w-[240px] shrink-0 border-r border-border-secondary"
          : readingPanePosition === "bottom"
            ? "w-full border-b border-border-secondary h-[40%] min-h-[200px]"
            : "w-full flex-1"
      }`}
      style={readingPanePosition === "right" && width ? { width } : undefined}
    >
      {/* Header */}
      <div className="px-3 py-2 flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold text-text-primary capitalize flex items-center gap-1.5">
            {isSmartFolder && <FolderSearch size={14} className="text-text-secondary shrink-0" />}
            {searchThreadIds !== null
              ? "Search results"
              : isSmartFolder
                ? activeSmartFolder?.name ?? "Smart Folder"
                : activeLabel === "inbox" && inboxViewMode === "split" && activeCategory !== "All"
                  ? `Inbox — ${activeCategory}`
                  : LABEL_MAP[activeLabel] !== undefined
                    ? activeLabel
                    : userLabels.find((l) => l.id === activeLabel)?.name ?? activeLabel}
          </h2>
          <span className="text-xs text-text-tertiary">
            {(inSearch ? searchIncomplete : loadingRest)
              ? "Counting conversations…"
              : `${filteredThreads.length.toLocaleString()} conversation${filteredThreads.length !== 1 ? "s" : ""}`}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <Tooltip content={senders.length === 0
                ? "Select a thread to search by its sender"
                : deletesSender
                  ? `Delete all emails from ${senderNames} in this folder${activeLabel === "trash" ? " for good" : ""}`
                : `${showsSenders
                    ? "Clear this search and go back to the mailbox"
                    : `Show all messages from ${senderNames} in this folder`}. ⌥-click ${activeLabel === "trash" ? "deletes them for good" : "moves them all to Trash"}.`}><button
            onClick={handleShowAllFromSender}
            aria-label={deletesSender ? `Delete all messages from ${senders.length > 1 ? "these senders" : "this sender"}` : `Show all messages from ${senders.length > 1 ? "these senders" : "this sender"}`}
            disabled={senders.length === 0}

            className={`rounded-lg p-1.5 transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              deletesSender
                ? "bg-danger/10 text-danger hover:bg-danger/20"
                : showsSenders
                ? "bg-bg-tertiary text-text-primary hover:bg-bg-hover"
                : "text-text-tertiary hover:bg-bg-hover hover:text-text-primary"
            }`}
          >
            {deletesSender ? <Trash2 size={15} /> : <UserSearch size={15} />}
          </button></Tooltip>
          <Tooltip content={unsubStatus === "done"
                ? "Unsubscribed"
                : unsubStatus === "none"
                  ? "No unsubscribe link in this thread"
                  : unsubStatus === "failed"
                    ? "Unsubscribe failed — click to retry"
                    : selectedThread
                      ? "Unsubscribe from this sender"
                      : "Select a thread to unsubscribe"}><button
            onClick={handleQuickUnsubscribe}
            disabled={!selectedThread}

            className={`rounded-lg p-1.5 transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              unsubStatus === "done"
                ? "text-success"
                : unsubStatus === "failed" || unsubStatus === "none"
                  ? "text-danger"
                  : "text-text-tertiary hover:bg-bg-hover hover:text-text-primary"
            }`}
          >
            {unsubStatus === "done" ? (
              <Check size={15} />
            ) : unsubStatus === "none" ? (
              <AlertCircle size={15} />
            ) : (
              <MailMinus size={15} className={unsubStatus === "loading" ? "animate-pulse" : ""} />
            )}
          </button></Tooltip>
          {activeLabel === "inbox" && searchThreadIds === null ? (
          <div className="flex items-center rounded-full bg-bg-tertiary/80 p-1 shadow-[inset_0_1px_1px_rgba(80,66,50,0.06)]">
            <button
              onClick={() => setInboxFocus("all")}
              aria-pressed={inboxFocus === "all"}
              className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                inboxFocus === "all" ? "bg-bg-primary text-text-primary shadow-sm" : "text-text-tertiary hover:text-text-secondary"
              }`}
            >
              All
            </button>
            <button
              onClick={() => setInboxFocus("important")}
              aria-pressed={inboxFocus === "important"}
              className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                inboxFocus === "important" ? "bg-bg-primary text-text-primary shadow-sm" : "text-text-tertiary hover:text-text-secondary"
              }`}
            >
              Important
            </button>
          </div>
          ) : (
          <select
            value={readFilter}
            onChange={(e) => setReadFilter(e.target.value as "all" | "read" | "unread")}
            className="text-xs bg-bg-tertiary text-text-secondary px-2 py-1 rounded-full border-0"
          >
            <option value="all">All</option>
            <option value="unread">Unread</option>
            <option value="read">Read</option>
          </select>
          )}
        </div>
      </div>

      {/* Category tabs (inbox + split mode only) */}
      {activeLabel === "inbox" && inboxViewMode === "split" && (
        <CategoryTabs
          activeCategory={activeCategory}
          onCategoryChange={setActiveCategory}
          unreadCounts={Object.fromEntries(categoryUnreadCounts)}
        />
      )}

      {/* Multi-select action bar */}
      <CSSTransition nodeRef={multiSelectBarRef} in={multiSelectCount > 0} timeout={150} classNames="slide-down" unmountOnExit>
        <div ref={multiSelectBarRef} className="px-3 py-2 border-b border-border-primary bg-bg-secondary flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-text-primary">
              {multiSelectCount.toLocaleString()} selected
            </span>
            {multiSelectCount < visibleThreads.length && (
              <button
                onClick={selectAll}
                className="text-xs text-text-secondary hover:text-text-primary transition-colors"
              >
                Select all
              </button>
            )}
          </div>
          <div className="flex items-center gap-1">
            <Tooltip content="Archive selected"><button
              onClick={handleBulkArchive}

              className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded transition-colors"
            >
              <Archive size={14} />
            </button></Tooltip>
            <Tooltip content="Delete selected. ⌥-click deletes whole conversations"><button
              onClick={handleBulkDelete}

              className="p-1.5 text-text-secondary hover:text-error hover:bg-bg-hover rounded transition-colors"
            >
              <Trash2 size={14} />
            </button></Tooltip>
            {mergeableAccountId && (
              <Tooltip content="Merge into one conversation"><button
                onClick={handleMerge}

                className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded transition-colors"
              >
                <Merge size={14} />
              </button></Tooltip>
            )}
            <Tooltip content={activeLabel === "spam" ? "Not spam" : "Report spam"}><button
              onClick={handleBulkSpam}

              className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded transition-colors"
            >
              <Ban size={14} />
            </button></Tooltip>
            <Tooltip content="Clear selection"><button
              onClick={clearMultiSelect}

              className="p-1.5 text-text-secondary hover:text-text-primary hover:bg-bg-hover rounded transition-colors"
            >
              <X size={14} />
            </button></Tooltip>
          </div>
        </div>
      </CSSTransition>

      {/* Thread list */}
      <div ref={scrollContainerRef} className="flex-1 overflow-y-auto">
        {isLoading && threads.length === 0 ? (
          <EmailListSkeleton />
        ) : filteredThreads.length === 0 && bundleRules.length === 0 ? (
          <EmptyStateForContext
            searchQuery={searchQuery}
            activeAccountId={activeAccountId}
            activeLabel={activeLabel}
            readFilter={readFilter}
            activeCategory={activeCategory}
          />
        ) : (
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            <div
              className="absolute left-0 top-0 w-full"
              style={{ transform: `translateY(${virtualizer.getVirtualItems()[0]?.start ?? 0}px)` }}
            >
              {virtualizer.getVirtualItems().map(({ key, index }) => {
                const item = items[index];
                if (!item) return null;
                if (item.kind === "bundle") {
                  return (
                    <div key={key} data-index={index} ref={virtualizer.measureElement}>
                      {renderBundle(item.rule)}
                    </div>
                  );
                }
                const { thread, bundle, divider } = item;
                const enters = index < 15 && Date.now() - enteredAt.current < ENTER_MS;
                return (
                  <div
                    key={key}
                    data-index={index}
                    ref={virtualizer.measureElement}
                    data-thread-id={thread.id}
                    className={bundle ? "pl-4" : enters ? "stagger-in" : undefined}
                    style={enters ? { animationDelay: `${index * 30}ms` } : undefined}
                  >
                    {divider && (
                      <div className="px-4 py-1.5 text-xs font-medium text-text-tertiary uppercase tracking-wider bg-bg-tertiary/50 border-b border-border-secondary">
                        Other emails
                      </div>
                    )}
                    <ThreadCard
                      thread={thread}
                      isSelected={thread.id === selectedThreadId}
                      onClick={handleThreadClick}
                      onContextMenu={handleThreadContextMenu}
                      category={bundle ?? categoryMap.get(thread.id)}
                      showCategoryBadge={!bundle && showsBundles}
                      showFolder={!bundle && (inSearch || activeLabel === "all" || isSmartFolder)}
                      searchExcerpt={bundle ? undefined : searchMatches.get(thread.id)?.excerpt}
                      highlightTerms={bundle ? undefined : searchHighlightTerms}
                      hasFollowUp={followUpThreadIds.has(thread.id)}
                      hasTask={taskThreadIds.has(thread.id)}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function EmptyStateForContext({
  searchQuery,
  activeAccountId,
  activeLabel,
  readFilter,
  activeCategory,
}: {
  searchQuery: string | null;
  activeAccountId: string | null;
  activeLabel: string;
  readFilter: string;
  activeCategory: string;
}) {
  if (searchQuery) {
    return <EmptyState illustration={NoSearchResultsIllustration} title="No results found" subtitle="Try a different search term" />;
  }
  if (readFilter !== "all") {
    return <EmptyState icon={Filter} title={`No ${readFilter} emails`} subtitle="Try changing the filter" />;
  }
  if (!activeAccountId) {
    return <EmptyState illustration={NoAccountIllustration} title="No account connected" subtitle="Add a Gmail account to get started" />;
  }

  switch (activeLabel) {
    case "inbox":
      if (activeCategory !== "All") {
        const categoryMessages: Record<string, { title: string; subtitle: string }> = {
          Primary: { title: "Primary is clear", subtitle: "No important conversations" },
          Updates: { title: "No updates", subtitle: "Notifications and transactional emails appear here" },
          Promotions: { title: "No promotions", subtitle: "Marketing and promotional emails appear here" },
          Social: { title: "No social emails", subtitle: "Social network notifications appear here" },
          Newsletters: { title: "No newsletters", subtitle: "Newsletters and subscriptions appear here" },
        };
        const msg = categoryMessages[activeCategory];
        if (msg) return <EmptyState illustration={InboxClearIllustration} title={msg.title} subtitle={msg.subtitle} />;
      }
      return <EmptyState illustration={InboxClearIllustration} title="You're all caught up" subtitle="No new conversations" />;
    case "starred":
      return <EmptyState illustration={GenericEmptyIllustration} title="No starred conversations" subtitle="Star emails to find them here" />;
    case "snoozed":
      return <EmptyState illustration={GenericEmptyIllustration} title="No snoozed emails" subtitle="Snoozed emails will appear here" />;
    case "sent":
      return <EmptyState illustration={GenericEmptyIllustration} title="No sent messages" />;
    case "drafts":
      return <EmptyState illustration={GenericEmptyIllustration} title="No drafts" />;
    case "trash":
      return <EmptyState illustration={GenericEmptyIllustration} title="Trash is empty" />;
    case "spam":
      return <EmptyState illustration={GenericEmptyIllustration} title="No spam" subtitle="Looking good!" />;
    case "all":
      return <EmptyState illustration={GenericEmptyIllustration} title="No emails yet" />;
    default:
      if (activeLabel.startsWith("smart-folder:")) {
        return <EmptyState icon={FolderSearch} title="No matching emails" subtitle="Try adjusting the smart folder query" />;
      }
      return <EmptyState illustration={GenericEmptyIllustration} title="Nothing here" subtitle="No conversations with this label" />;
  }
}
