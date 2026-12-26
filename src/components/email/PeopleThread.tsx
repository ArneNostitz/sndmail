import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronsDownUp, ChevronsUpDown, ExternalLink, Plus, Trash2, UserRound, X } from "lucide-react";
import { getMessagesWithPeople, type DbMessage, type PeopleCursor } from "@/services/db/messages";
import { getSetting } from "@/services/db/settings";
import { getAllowlistedSenders } from "@/services/db/imageAllowlist";
import { cacheThreadForOpening } from "@/services/threads/openThread";
import { recoverMissingBodies } from "@/services/threads/recoverMissingBodies";
import { deletePeople } from "@/services/deleteMail";
import { folderName } from "@/services/search/folderScope";
import { useActiveLabel } from "@/hooks/useRouteNavigation";
import { useLabelStore } from "@/stores/labelStore";
import { useSmartFolderStore } from "@/stores/smartFolderStore";
import { useAltKey } from "@/hooks/useAltKey";
import { useOwnAddresses } from "@/hooks/useOwnAddresses";
import { mailAccounts, useAccountStore } from "@/stores/accountStore";
import { useContextMenuStore } from "@/stores/contextMenuStore";
import { reportError } from "@/stores/toastStore";
import { useUIStore } from "@/stores/uiStore";
import { navigateToPeople, navigateToThread } from "@/router/navigate";
import {
  hostOf, isHostEntry, matchesPeopleScope, messageInPeopleScope, parsePeopleEntry,
  parsePeopleScope, peopleEntryLabel, PUBLIC_DOMAINS,
} from "@/utils/peopleScope";
import { Button } from "@/components/ui/Button";
import { MessageSkeleton } from "@/components/ui/Skeleton";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip } from "@/components/ui/Tooltip";
import type { EmailSelectionRequest } from "./EmailRenderer";
import { ChatMessage } from "./ChatMessage";
import { isSentByMe } from "@/services/accounts/sentByMe";
import { MessageItem } from "./MessageItem";
import { RawMessageModal } from "./RawMessageModal";

/** Every unfolded mail is an iframe, so a page is what one screenful of reading can bear. */
const PAGE_SIZE = 25;

/** What starts open. Single messages the user folds by hand are exceptions to it. */
type FoldMode = "sender" | "all" | "none";

const messageKey = (m: DbMessage) => `${m.account_id}:${m.id}`;

function sameRow(a: DbMessage, b: DbMessage): boolean {
  return (Object.keys(b) as (keyof DbMessage)[]).every((key) => a[key] === b[key]);
}

interface PeopleThreadProps {
  /** Senders and hosts, comma separated — see `parsePeopleScope`. */
  people: string;
}

/**
 * All mail from a sender, a host, or any mix of them, read as one thread.
 *
 * Newest first, across every mailbox. Their mail starts open and the user's
 * replies start folded: the replies are there for context, and quoting them in
 * full would bury what the other side said.
 */
export function PeopleThread({ people }: PeopleThreadProps) {
  const scope = useMemo(() => parsePeopleScope(people), [people]);
  const accounts = useAccountStore((s) => s.accounts);
  const accountKey = mailAccounts(accounts).filter((a) => a.isActive).map((a) => a.id).join(",");
  const accountIds = useMemo(() => (accountKey ? accountKey.split(",") : []), [accountKey]);
  const ownAddresses = useOwnAddresses(accountIds);
  const threadViewMode = useUIStore((s) => s.threadViewMode);
  const openMenu = useContextMenuStore((s) => s.openMenu);

  const [rows, setRows] = useState<DbMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [foldMode, setFoldMode] = useState<FoldMode>("sender");
  const [toggled, setToggled] = useState<Set<string>>(() => new Set());
  const [blockImages, setBlockImages] = useState<boolean | null>(null);
  const [allowlisted, setAllowlisted] = useState<Set<string>>(() => new Set());
  const [rawTarget, setRawTarget] = useState<{ messageId: string; accountId: string } | null>(null);

  // How far the user has paged, so a refresh does not throw them back to page one
  const loadedCountRef = useRef(0);
  // A refresh and a "load earlier" can overlap; only the latest may write
  const requestRef = useRef(0);
  const loadingMoreRef = useRef(false);

  const load = useCallback(async (before: PeopleCursor | null) => {
    const request = ++requestRef.current;
    const limit = before ? PAGE_SIZE : Math.max(PAGE_SIZE, loadedCountRef.current);
    const page = await getMessagesWithPeople(accountIds, scope, [...ownAddresses], limit, before);
    if (request !== requestRef.current) return false;
    setRows((prev) => {
      // Unchanged rows keep their identity, or every background sync would
      // rebuild every open message
      const known = new Map(prev.map((m) => [messageKey(m), m]));
      const fresh = page.map((m) => {
        const old = known.get(messageKey(m));
        return old && sameRow(old, m) ? old : m;
      });
      return before ? [...prev, ...fresh] : fresh;
    });
    loadedCountRef.current = before ? loadedCountRef.current + page.length : page.length;
    setHasMore(page.length === limit);
    setLoadError(null);
    return true;
  }, [accountIds, scope, ownAddresses]);

  const reload = useCallback(async () => {
    try {
      // Superseded by a newer load — that one says when loading is over
      if (!(await load(null))) return;
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
    setLoading(false);
  }, [load]);

  useEffect(() => {
    // The addresses load a beat later; without them the replies would be missing
    if (ownAddresses.size === 0) return;
    void reload();
    // A page being fetched would be thrown away by a refresh overtaking it;
    // the next sync is a minute off
    const refresh = () => { if (!loadingMoreRef.current) void reload(); };
    window.addEventListener("sndmail-sync-done", refresh);
    window.addEventListener("sndmail-message-sent", refresh);
    return () => {
      requestRef.current++;
      window.removeEventListener("sndmail-sync-done", refresh);
      window.removeEventListener("sndmail-message-sent", refresh);
    };
  }, [reload, ownAddresses]);

  const handleLoadMore = async () => {
    const last = rows[rows.length - 1];
    if (!last || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      await load({ date: last.date, id: last.id });
    } catch (err) {
      reportError("Could not load earlier emails", err);
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  };

  // The query is a little wide; paging works on `rows`, reading on this
  const messages = useMemo(
    () => rows.filter((m) => messageInPeopleScope(m, scope, ownAddresses)),
    [rows, scope, ownAddresses],
  );

  useEffect(() => {
    getSetting("block_remote_images")
      .then((value) => setBlockImages(value !== "false"))
      .catch(() => setBlockImages(true));
  }, []);

  useEffect(() => {
    let cancelled = false;
    const byAccount = new Map<string, Set<string>>();
    for (const m of messages) {
      if (!m.from_address) continue;
      byAccount.set(m.account_id, (byAccount.get(m.account_id) ?? new Set()).add(m.from_address));
    }
    Promise.all([...byAccount].map(async ([accountId, senders]) =>
      [...await getAllowlistedSenders(accountId, [...senders])].map((sender) => `${accountId}:${sender}`),
    )).then((lists) => {
      if (!cancelled) setAllowlisted(new Set(lists.flat()));
    }).catch((err) => console.warn("Could not read the image allowlist:", err));
    return () => { cancelled = true; };
  }, [messages]);

  // Bodies the sync never stored. Each message is asked for once, so a server
  // that keeps refusing does not get asked again on every refresh.
  const recoveryTriedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const missing = messages.filter(
      (m) => !m.body_html && !m.body_text && !recoveryTriedRef.current.has(messageKey(m)),
    );
    if (missing.length === 0) return;
    const byAccount = new Map<string, DbMessage[]>();
    for (const m of missing) {
      recoveryTriedRef.current.add(messageKey(m));
      byAccount.set(m.account_id, [...(byAccount.get(m.account_id) ?? []), m]);
    }
    Promise.all([...byAccount].map(([accountId, list]) => recoverMissingBodies(accountId, list)))
      .then((recovered) => { if (recovered.some(Boolean)) void reload(); })
      .catch((err) => console.warn("Could not recover missing email bodies:", err));
  }, [messages, reload]);

  // The message menu's "View Source" is answered by whichever thread is open
  useEffect(() => {
    const handler = (e: Event) => setRawTarget((e as CustomEvent).detail);
    window.addEventListener("sndmail-view-raw-message", handler);
    return () => window.removeEventListener("sndmail-view-raw-message", handler);
  }, []);

  const setFold = (mode: FoldMode) => {
    setFoldMode(mode);
    setToggled(new Set());
  };

  const toggleOne = (key: string) => {
    setToggled((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };

  const openConversation = async (message: DbMessage) => {
    try {
      if (!(await cacheThreadForOpening(message.account_id, message.thread_id))) {
        reportError("Could not open this conversation", "It is no longer in the mailbox.");
        return;
      }
      navigateToThread(message.thread_id);
    } catch (err) {
      reportError("Could not open this conversation", err);
    }
  };

  const handleContextMenu = (e: React.MouseEvent, m: DbMessage) => {
    e.preventDefault();
    openMenu("message", { x: e.clientX, y: e.clientY }, {
      messageId: m.id,
      threadId: m.thread_id,
      accountId: m.account_id,
      fromAddress: m.from_address,
      fromName: m.from_name,
      replyTo: m.reply_to,
      toAddresses: m.to_addresses,
      ccAddresses: m.cc_addresses,
      subject: m.subject,
      date: m.date,
      bodyHtml: m.body_html,
      bodyText: m.body_text,
    });
  };

  const handleSelectionMenu = (m: DbMessage, request: EmailSelectionRequest) => {
    openMenu("textSelection", request.position, {
      accountId: m.account_id,
      threadId: m.thread_id,
      messageId: m.id,
      text: request.text,
      contextMenu: request.contextMenu,
    });
  };

  return (
    <div className="flex h-full w-full min-w-0 flex-1 flex-col">
      <PeopleHeader scope={scope} />

      <div className="flex flex-wrap items-center gap-1 border-b border-border-secondary px-5 py-1.5">
        <span className="mr-auto text-xs text-text-tertiary">
          {loading ? "Loading…" : `${messages.length}${hasMore ? "+" : ""} email${messages.length === 1 ? "" : "s"}, newest first`}
        </span>
        <FoldButton icon={ChevronsUpDown} label="Unfold all" onClick={() => setFold("all")} />
        <FoldButton icon={ChevronsDownUp} label="Collapse all" onClick={() => setFold("none")} />
        <FoldButton icon={UserRound} label="Unfold sender" onClick={() => setFold("sender")} />
      </div>

      <div className="flex-1 overflow-y-auto">
        {loadError ? (
          <div className="p-6" role="alert">
            <p>Could not load these emails</p>
            <p className="text-sm text-text-secondary">{loadError}</p>
            <button className="mt-3 text-accent underline" onClick={() => void reload()}>Retry</button>
          </div>
        ) : loading ? (
          <><MessageSkeleton /><MessageSkeleton /></>
        ) : messages.length === 0 && !hasMore ? (
          <p className="p-6 text-sm text-text-tertiary">
            No emails from {scope.map(peopleEntryLabel).join(" or ")}.
          </p>
        ) : null}

        {!loadError && messages.map((m, index) => {
          const key = messageKey(m);
          const mine = isSentByMe(m, ownAddresses);
          const foldedByMode = foldMode === "none" || (foldMode === "sender" && mine);
          const folding = {
            collapsed: foldedByMode !== toggled.has(key),
            onToggleCollapse: () => toggleOne(key),
          };
          const shared = {
            message: m,
            blockImages,
            senderAllowlisted: allowlisted.has(`${m.account_id}:${m.from_address}`),
            onContextMenu: (e: React.MouseEvent) => handleContextMenu(e, m),
            onSelectionContextMenu: (request: EmailSelectionRequest) => handleSelectionMenu(m, request),
            ...folding,
          };
          const previous = messages[index - 1];
          const startsConversation =
            previous?.thread_id !== m.thread_id || previous.account_id !== m.account_id;
          return (
            <div key={key} data-people-message={m.id}>
              {/* Mail from many conversations runs together here, so each run says which it is */}
              {startsConversation && (
                <Tooltip content="Open this conversation to reply">
                  <button
                    onClick={() => void openConversation(m)}
                    className="group flex w-full items-center gap-2 border-t border-border-secondary bg-bg-tertiary/50 px-4 py-1.5 text-left hover:bg-bg-hover transition-colors"
                  >
                    <span className="flex-1 truncate text-xs font-medium text-text-secondary">
                      {m.subject || "(No subject)"}
                    </span>
                    <ExternalLink size={12} className="shrink-0 text-text-tertiary group-hover:text-accent" />
                  </button>
                </Tooltip>
              )}
              {threadViewMode === "chat"
                ? <ChatMessage {...shared} isMine={mine} />
                : <MessageItem {...shared} isLast={false} ownAddresses={ownAddresses} />}
            </div>
          );
        })}

        {hasMore && !loadError && (
          <button
            onClick={() => void handleLoadMore()}
            disabled={loadingMore}
            className="flex w-full items-center justify-center gap-2 px-4 py-3 text-xs text-accent hover:bg-bg-hover transition-colors disabled:opacity-50"
          >
            {loadingMore && <Spinner size={12} label="Loading earlier emails" />}
            Load earlier emails
          </button>
        )}
      </div>

      {rawTarget && (
        <RawMessageModal
          isOpen
          onClose={() => setRawTarget(null)}
          messageId={rawTarget.messageId}
          accountId={rawTarget.accountId}
        />
      )}
    </div>
  );
}

function FoldButton({ icon: Icon, label, onClick }: {
  icon: typeof UserRound;
  label: string;
  onClick: () => void;
}) {
  return (
    <Button type="button" variant="ghost" size="xs" onClick={onClick} className="gap-1">
      <Icon size={12} />
      {label}
    </Button>
  );
}

/** Whose mail this is, as chips that can be dropped, widened to the host, or added to. */
function PeopleHeader({ scope }: { scope: string[] }) {
  const withReplies = useAltKey();
  const activeLabel = useActiveLabel();
  const labels = useLabelStore((s) => s.labels);
  const smartFolders = useSmartFolderStore((s) => s.folders);
  const folder = folderName(activeLabel, labels, smartFolders.find((f) => `smart-folder:${f.id}` === activeLabel));
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);

  // The host of each listed sender, where it would actually add someone
  const hosts = [...new Set(scope.filter((e) => !isHostEntry(e)).map(hostOf))].filter(
    (host): host is string =>
      !!host && !PUBLIC_DOMAINS.has(host) && !matchesPeopleScope(`anyone@${host}`, scope),
  );

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const entry = parsePeopleEntry(draft);
    if (!entry) {
      setInvalid(draft.trim() !== "");
      return;
    }
    navigateToPeople([...scope, entry]);
  };

  return (
    <div className="flex items-start gap-3 border-b border-border-secondary px-5 py-4">
      <div className="min-w-0 flex-1">
        <h1 className="text-xl font-semibold tracking-tight text-text-primary">All emails from</h1>
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
          {scope.map((entry) => (
            <span key={entry} className="flex max-w-full items-center gap-1 rounded-full bg-accent/10 py-0.5 pl-2.5 pr-1 text-accent">
              <span className="truncate">{peopleEntryLabel(entry)}</span>
              {scope.length > 1 && (
                <button
                  onClick={() => navigateToPeople(scope.filter((e) => e !== entry))}
                  aria-label={`Remove ${peopleEntryLabel(entry)}`}
                  className="rounded-full p-0.5 hover:bg-accent/20"
                >
                  <X size={10} />
                </button>
              )}
            </span>
          ))}
          {hosts.map((host) => (
            <button
              key={host}
              onClick={() => navigateToPeople([...scope, host])}
              className="flex items-center gap-1 rounded-full border border-dashed border-border-primary px-2.5 py-0.5 text-text-secondary hover:bg-bg-hover"
            >
              <Plus size={10} />
              everyone at @{host}
            </button>
          ))}
          <form onSubmit={add}>
            <input
              value={draft}
              onChange={(e) => { setDraft(e.target.value); setInvalid(false); }}
              placeholder="Add sender or host"
              aria-label="Add sender or host"
              aria-invalid={invalid}
              className={`w-40 rounded-full border bg-transparent px-2.5 py-0.5 text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-1 focus:ring-accent ${
                invalid ? "border-danger" : "border-border-primary"
              }`}
            />
          </form>
          {invalid && <span role="alert" className="text-danger">Type an address or a host like acme.com</span>}
        </div>
      </div>
      <Tooltip content={withReplies
        ? `Delete all their emails in ${folder}, and choose whether your replies go too`
        : `Delete all their emails in ${folder}. Your replies stay. ⌥-click to delete them too`}>
        <button
          onClick={(e) => void deletePeople(scope, { offerReplies: e.altKey })}
          aria-label={withReplies ? "Delete all emails with replies" : "Delete all emails from them"}
          className={`toolbar-icon-button h-7 w-7 shrink-0 ${withReplies ? "bg-danger/10 text-danger" : "hover:text-danger"}`}
        >
          <Trash2 size={14} />
        </button>
      </Tooltip>
      <Tooltip content="Close and go back">
        <button onClick={() => navigateToPeople([])} aria-label="Close all emails view" className="toolbar-icon-button h-7 w-7 shrink-0">
          <X size={14} />
        </button>
      </Tooltip>
    </div>
  );
}
