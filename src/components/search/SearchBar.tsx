import { useState, useRef, useCallback, useEffect } from "react";
import { CSSTransition } from "react-transition-group";
import { filterMessagesForSearch, searchMessages } from "@/services/db/search";
import { NO_LIMIT } from "@/services/db/threads";
import { useAccountStore, listedAccountIds } from "@/stores/accountStore";
import { ROW_NOTE_MS, useThreadStore } from "@/stores/threadStore";
import { useSmartFolderStore } from "@/stores/smartFolderStore";
import { InputDialog } from "@/components/ui/InputDialog";
import { Search, X, FolderPlus, Brain } from "lucide-react";

import { useActiveLabel } from "@/hooks/useRouteNavigation";
import { useLabelStore } from "@/stores/labelStore";
import { useShortcutStore } from "@/stores/shortcutStore";
import { shortcutHint } from "@/utils/formatShortcut";
import { parseSearchQuery } from "@/services/search/searchParser";
import { folderName, folderScope } from "@/services/search/folderScope";
import {
  isSemanticSearchReady,
  semanticSearch,
} from "@/services/search/semanticSearchRuntime";
import {
  combineSearchMatches,
  semanticHitMessageId,
} from "@/services/search/semanticSearchMerge";
import type { SearchScope } from "@/services/search/searchQueryBuilder";

import { Tooltip } from "@/components/ui/Tooltip";
const searchPresets = [
  { label: "From", token: "from:", needsValue: true },
  { label: "To", token: "to:", needsValue: true },
  { label: "Subject", token: "subject:", needsValue: true },
  { label: "Has attachments", token: "has:attachment", needsValue: false },
  { label: "Unread", token: "is:unread", needsValue: false },
] as const;

/** How many hits a search for words shows before it has found them all. */
const FIRST_HITS = 500;
/** How long keyword results wait for semantic ones before showing on their own. */
const SEMANTIC_GRACE_MS = 400;
/** How long the options stay after the last keystroke or the pointer leaving. */
const OPTIONS_LINGER_MS = 1200;

function hasIncompleteOperator(query: string): boolean {
  return /(?:^|\s)(?:from|to|subject|before|after|label):\s*$/i.test(query);
}

function presetIsActive(query: string, token: string): boolean {
  const operator = token.slice(0, token.indexOf(":"));
  return token.endsWith(":")
    ? new RegExp(`(?:^|\\s)${operator}:`, "i").test(query)
    : new RegExp(`(?:^|\\s)${token.replace(":", "\\:")}(?=\\s|$)`, "i").test(query);
}

export function SearchBar() {
  const searchQuery = useThreadStore((s) => s.searchQuery);
  const searchKey = useShortcutStore((s) => shortcutHint(s.keyMap["app.search"]));
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const unifiedInbox = useAccountStore((s) => s.unifiedInbox);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const activeLabel = useActiveLabel();
  const labels = useLabelStore((s) => s.labels);
  const smartFolder = useSmartFolderStore((s) =>
    s.folders.find((f) => `smart-folder:${f.id}` === activeLabel),
  );
  const accountKey = useAccountStore((s) => listedAccountIds(s).join(","));
  const scope = useThreadStore((s) => s.searchScope);
  const setScope = useThreadStore((s) => s.setSearchScope);
  const [sort, setSort] = useState<"newest" | "oldest" | "relevance">("newest");
  const [semanticEnabled, setSemanticEnabled] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [revision, setRevision] = useState(0);
  const [hovered, setHovered] = useState(false);
  // Tabbing into the options, or an open sort menu, keeps them on screen
  const [panelFocused, setPanelFocused] = useState(false);
  const [typing, setTyping] = useState(false);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const optionsRef = useRef<HTMLDivElement | null>(null);
  // Hover and typing bring the options up; focus alone does not, or they
  // would cover the results for as long as the cursor sits in the field.
  // A failed search says so only here, so it keeps them open.
  const showSearchOptions = hovered || typing || panelFocused || error !== null;

  const lingerOptions = useCallback(() => {
    setTyping(true);
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => setTyping(false), OPTIONS_LINGER_MS);
  }, []);
  const hideOptions = useCallback(() => {
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    setTyping(false);
  }, []);
  useEffect(() => () => {
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
  }, []);

  const currentName = folderName(activeLabel, labels, smartFolder);
  useEffect(() => {
    setScope("current");
  }, [activeLabel, accountKey, setScope]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      clearTimeout(timer);
      // Rows still saying what is happening to them would vanish mid-sentence
      const leaving = useThreadStore.getState().removingThreadIds.size > 0;
      if (leaving) timer = setTimeout(() => setRevision((v) => v + 1), ROW_NOTE_MS);
      else setRevision((v) => v + 1);
    };
    window.addEventListener("sndmail-sync-done", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("sndmail-sync-done", refresh);
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    setError(null);
    if (!searchQuery.trim()) {
      setSearching(false);
      return;
    }
    if (hasIncompleteOperator(searchQuery)) {
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const folder = scope === "current" ? activeLabel : scope;
        const parsedQuery = parseSearchQuery(searchQuery);
        const account = unifiedInbox ? undefined : (activeAccountId ?? undefined);
        const searchScope: SearchScope = {
          accountIds: accountKey ? accountKey.split(",") : [],
          sort,
          ...folderScope(folder, scope === "current" ? smartFolder : null),
        };
        const publish = (matches: ReturnType<typeof combineSearchMatches>, incomplete = false) => {
          if (cancelled) return;
          useThreadStore
            .getState()
            .setSearch(searchQuery, new Set(matches.keys()), matches, incomplete);
        };
        // A search for words can find most of the mailbox: the best hits show
        // at once and the rest follow. Anything else is quick and comes whole.
        const freeText = parsedQuery.freeText.trim();
        let rows = await searchMessages(searchQuery, account, freeText ? FIRST_HITS : NO_LIMIT, searchScope);
        if (cancelled) return;
        if (freeText && rows.length === FIRST_HITS) {
          // The same search running again keeps what it had until it is done
          if (!useThreadStore.getState().searchThreadIds?.size) {
            publish(combineSearchMatches(rows, [], [], sort), true);
          }
          const first = new Set(rows.map((row) => row.message_id));
          const all = await searchMessages(searchQuery, account, NO_LIMIT, { ...searchScope, withoutExcerpt: true });
          if (cancelled) return;
          rows = [...rows, ...all.filter((row) => !first.has(row.message_id))];
        }
        const keywordMatches = combineSearchMatches(rows, [], [], sort);
        // Hybrid results ride on top of the keyword matches. Semantic search
        // is additive and best-effort: any failure leaves the keyword results
        // untouched, so it never breaks the search itself. The popup toggle
        // turns the semantic layer off for this search.
        if (!cancelled && freeText && semanticEnabled && isSemanticSearchReady()) {
          // The first query after a pause loads the model, which takes
          // seconds; the keyword results do not wait for that.
          const early = setTimeout(() => publish(keywordMatches), SEMANTIC_GRACE_MS);
          try {
            const { hits } = await semanticSearch(freeText, 100);
            const ids = new Set(
              hits.map(semanticHitMessageId).filter((id): id is string => id !== null),
            );
            const semanticRows = await filterMessagesForSearch(
              [...ids],
              parsedQuery,
              account,
              searchScope,
            );
            publish(combineSearchMatches(rows, hits, semanticRows, sort));
          } catch (err) {
            console.warn("Semantic search failed, showing keyword results:", err);
            publish(keywordMatches);
          } finally {
            clearTimeout(early);
          }
        } else {
          publish(keywordMatches);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          useThreadStore.getState().setSearch(searchQuery, new Set());
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    searchQuery,
    scope,
    sort,
    activeLabel,
    activeAccountId,
    unifiedInbox,
    accountKey,
    revision,
    smartFolder,
    semanticEnabled,
  ]);

  const [showSaveModal, setShowSaveModal] = useState(false);

  const handleSaveAsSmartFolder = useCallback(() => {
    if (useThreadStore.getState().searchQuery.trim().length < 2) return;
    setShowSaveModal(true);
  }, []);

  const handleChange = (value: string) => {
    lingerOptions();
    useThreadStore.getState().setSearch(value, value.trim() ? new Set() : null);
  };

  const handleClear = useCallback(() => {
    useThreadStore.getState().clearSearch();
    inputRef.current?.focus();
  }, []);

  const handlePreset = useCallback((token: string, needsValue: boolean) => {
    const current = useThreadStore.getState().searchQuery.trim();
    let next = current;
    if (needsValue) {
      if (!presetIsActive(current, token)) next = `${current} ${token}`.trim();
    } else {
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const tokenPattern = new RegExp(`(?:^|\\s)${escaped}(?=\\s|$)`, "i");
      next = tokenPattern.test(current)
        ? current.replace(tokenPattern, " ").replace(/\s+/g, " ").trim()
        : `${current} ${token}`.trim();
    }
    useThreadStore.getState().setSearch(next, next ? new Set() : null);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(next.length, next.length);
    });
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      useThreadStore.getState().clearSearch();
      hideOptions();
      inputRef.current?.blur();
    }
  };

  return (
    <div
      className="relative"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => {
        setHovered(false);
        lingerOptions();
      }}
    >
      <div className="relative">
        <Search
          size={14}
          className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-tertiary pointer-events-none"
        />
        <input
          ref={inputRef}
          type="text"
          aria-label="Search mail"
          value={searchQuery}
          onChange={(e) => handleChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Search... (from: to: has:attachment)"
          className="w-full bg-bg-secondary/80 text-text-primary text-sm pl-9 pr-16 py-2.5 rounded-full shadow-[inset_0_1px_1px_rgba(80,66,50,0.06)] focus:bg-white focus:ring-2 focus:ring-accent/15 focus:outline-none placeholder:text-text-tertiary"
        />
        {!searchQuery && searchKey && (
          <kbd
            aria-hidden="true"
            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 rounded border border-border-primary bg-bg-primary px-1.5 py-0.5 font-sans text-[0.6875rem] leading-none text-text-tertiary"
          >
            {searchKey}
          </kbd>
        )}
        {searchQuery && (
          <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
            {searchQuery.trim().length >= 2 && (
              <Tooltip content="Save as Smart Folder"><button
                onClick={handleSaveAsSmartFolder}
                className="text-text-tertiary hover:text-accent transition-colors"

              >
                <FolderPlus size={14} />
              </button></Tooltip>
            )}
            <button
              onClick={handleClear}
              aria-label="Clear search"
              className="text-text-tertiary hover:text-text-primary transition-colors"
            >
              <X size={14} />
            </button>
          </div>
        )}
      </div>
      <CSSTransition nodeRef={optionsRef} in={showSearchOptions} timeout={200} classNames="fade" unmountOnExit>
        <div
          ref={optionsRef}
          onFocus={(event) => {
            if (event.target instanceof HTMLSelectElement || event.target.matches(":focus-visible")) {
              setPanelFocused(true);
            }
          }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setPanelFocused(false);
          }}
          className="absolute right-0 top-full z-50 mt-2 w-[min(26rem,calc(100vw-1rem))] max-w-[calc(100vw-1rem)] rounded-xl border border-border-primary bg-bg-primary p-3 shadow-xl"
        >
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-xs text-text-secondary">
              Sort
              <select
                aria-label="Sort search results"
                value={sort}
                onChange={(event) => {
                  setSort(event.target.value as typeof sort);
                  event.target.blur();
                }}
                className="rounded border border-border-primary bg-bg-primary px-2 py-1 text-text-primary"
              >
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
                <option value="relevance">Relevance</option>
              </select>
            </label>
            <div className="flex flex-wrap gap-1" role="group" aria-label="Search filters">
              {searchPresets.map(({ label, token, needsValue }) => {
                const active = presetIsActive(searchQuery, token);
                return (
                  <button
                    key={token}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handlePreset(token, needsValue)}
                    className={`rounded-full border px-2 py-0.5 text-xs transition-colors ${active ? "border-accent/40 bg-accent-light text-accent" : "border-border-primary text-text-secondary hover:bg-bg-hover"}`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap gap-1" role="group" aria-label="Search folders">
              {[
                ["current", currentName],
                ["all", "All mail"],
                ["spam", "Spam"],
                ["trash", "Trash"],
                ["everywhere", "All folders"],
              ]
                .filter(([id]) => id !== "all" || activeLabel !== "all")
                .map(([id, name]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={scope === id}
                    onClick={() => setScope(id!)}
                    className={`rounded px-2 py-0.5 text-xs ${scope === id ? "bg-accent text-white" : "bg-bg-tertiary text-text-secondary hover:bg-bg-hover"}`}
                  >
                    {name}
                  </button>
                ))}
            </div>
            <div className="flex flex-wrap gap-1" role="group" aria-label="Semantic search">
              <Tooltip
                content={
                  isSemanticSearchReady()
                    ? "Include semantic (meaning-based) matches on top of keyword matches"
                    : "Turn on Semantic Search in Settings first"
                }
                placement="top"
              >
                <button
                  type="button"
                  aria-pressed={semanticEnabled}
                  disabled={!isSemanticSearchReady()}
                  onClick={() => setSemanticEnabled((value) => !value)}
                  className={`flex items-center gap-1 rounded px-2 py-0.5 text-xs ${
                    semanticEnabled && isSemanticSearchReady()
                      ? "bg-accent text-white"
                      : "bg-bg-tertiary text-text-secondary hover:bg-bg-hover"
                  } disabled:cursor-not-allowed disabled:opacity-60`}
                >
                  <Brain size={12} />
                  Semantic
                </button>
              </Tooltip>
            </div>
            {searchQuery && (
              <p role="status" className="pt-1 text-xs text-text-tertiary">
                {hasIncompleteOperator(searchQuery)
                  ? "Type a value to finish this filter"
                  : searching
                    ? "Searching…"
                    : `Searching downloaded mail • up to 500 message matches${
                        semanticEnabled && isSemanticSearchReady()
                          ? " • semantic matches included"
                          : ""
                      }`}
              </p>
            )}
            {error && (
              <p role="alert" className="pt-1 text-xs text-danger">
                Search failed: {error}
              </p>
            )}
          </div>
        </div>
      </CSSTransition>
      <InputDialog
        isOpen={showSaveModal}
        onClose={() => setShowSaveModal(false)}
        onSubmit={(values) => {
          useSmartFolderStore
            .getState()
            .createFolder(
              values.name!.trim(),
              useThreadStore.getState().searchQuery.trim(),
              activeAccountId ?? undefined,
            );
        }}
        title="Save as Smart Folder"
        fields={[
          { key: "name", label: "Name", defaultValue: searchQuery.trim() },
        ]}
        submitLabel="Save"
      />
    </div>
  );
}
