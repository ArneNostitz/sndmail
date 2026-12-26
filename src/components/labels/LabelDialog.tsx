import { useEffect, useMemo, useRef, useState } from "react";
import { CSSTransition } from "react-transition-group";
import { Check, Minus, Plus, Search, Tag } from "lucide-react";
import { sharedLabels, useLabelStore, type SharedLabel } from "@/stores/labelStore";
import { useAccountStore } from "@/stores/accountStore";
import { useThreadStore } from "@/stores/threadStore";
import { findThread } from "@/stores/threadLookup";
import { notify, reportError } from "@/stores/toastStore";
import { addThreadLabel, removeThreadLabel, runBulkAction, type BulkTarget } from "@/services/emailActions";
import { getSenderLabelIds, labelSender, stopLabelingSender } from "@/services/labels/labelSender";
import { getActiveLabel } from "@/router/navigate";

interface TargetThread extends BulkTarget {
  labelIds: string[];
}

type LabelTarget =
  | { kind: "threads"; threads: TargetThread[] }
  | { kind: "sender"; accountId: string; address: string; labelIds: string[] };

type Checked = "all" | "some" | "none";

/**
 * Put labels on mail without moving it. Opens on `sndmail-label-threads`
 * (the `l` shortcut and the menus) or, for everything one address sends, on
 * `sndmail-label-sender`.
 */
export function LabelDialog() {
  const [target, setTarget] = useState<LabelTarget | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const overlayRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const labelsByAccount = useLabelStore((s) => s.labelsByAccount);
  const accounts = useAccountStore((s) => s.accounts);

  useEffect(() => {
    const show = (next: LabelTarget) => {
      setQuery("");
      setIndex(0);
      setTarget(next);
      setOpen(true);
    };
    const onThreads = (e: Event) => {
      const { threadIds } = (e as CustomEvent<{ threadIds: string[] }>).detail;
      const store = useThreadStore.getState();
      const threads = threadIds.flatMap((id) => {
        const thread = findThread(store, id);
        return thread ? [{ accountId: thread.accountId, threadId: id, labelIds: thread.labelIds }] : [];
      });
      if (threads.length > 0) show({ kind: "threads", threads });
    };
    const onSender = async (e: Event) => {
      const { accountId, address } = (e as CustomEvent<{ accountId: string; address: string }>).detail;
      try {
        show({ kind: "sender", accountId, address, labelIds: await getSenderLabelIds(accountId, address) });
      } catch (err) {
        reportError("Could not read the mail rules", err);
      }
    };
    window.addEventListener("sndmail-label-threads", onThreads);
    window.addEventListener("sndmail-label-sender", onSender);
    return () => {
      window.removeEventListener("sndmail-label-threads", onThreads);
      window.removeEventListener("sndmail-label-sender", onSender);
    };
  }, []);

  const accountIds = useMemo(
    () => !target ? [] : target.kind === "sender" ? [target.accountId] : [...new Set(target.threads.map((t) => t.accountId))],
    [target],
  );
  const usesFolders = accountIds.some((id) => accounts.find((a) => a.id === id)?.provider === "imap");
  const labels = useMemo(() => sharedLabels(labelsByAccount, accountIds), [labelsByAccount, accountIds]);
  const name = query.trim();
  const matches = labels.filter((l) => l.name.toLowerCase().includes(name.toLowerCase()));
  const canCreate = name !== "" && !labels.some((l) => l.name.toLowerCase() === name.toLowerCase());
  const rowCount = matches.length + (canCreate ? 1 : 0);

  const checkedState = (label: SharedLabel): Checked => {
    if (!target) return "none";
    if (target.kind === "sender") return target.labelIds.includes(label.ids[target.accountId]!) ? "all" : "none";
    const count = target.threads.filter((t) => t.labelIds.includes(label.ids[t.accountId]!)).length;
    return count === 0 ? "none" : count === target.threads.length ? "all" : "some";
  };

  const applyToThreads = async (threads: TargetThread[], label: Pick<SharedLabel, "name" | "ids">, remove: boolean) => {
    const affected = threads.filter((t) => t.labelIds.includes(label.ids[t.accountId]!) === remove);
    // Taking off the label being looked at takes the mail out of this list
    const leaves = remove && Object.values(label.ids).includes(getActiveLabel());
    const { failed } = await runBulkAction(affected, async ({ accountId, threadId }) => {
      const change = remove ? removeThreadLabel : addThreadLabel;
      const result = await change(accountId, threadId, label.ids[accountId]!);
      if (!result.success) throw new Error(result.error);
    }, { removes: leaves });
    if (failed > 0) {
      reportError(
        `Could not ${remove ? "remove" : "add"} the label “${label.name}”`,
        `${failed} of ${affected.length} conversations were not changed.`,
      );
    }
  };

  const applyToSender = async (accountId: string, address: string, label: { id: string; name: string }, remove: boolean) => {
    if (remove) {
      await stopLabelingSender(accountId, address, label.id);
      notify("success", `New emails from ${address} no longer get “${label.name}”`, "Emails that have the label keep it.");
      return;
    }
    const { labeled, failed } = await labelSender(accountId, address, label);
    const count = `${labeled} existing conversation${labeled === 1 ? "" : "s"} labeled. New emails get the label too.`;
    if (failed > 0) reportError(`Could not label everything from ${address}`, `${failed} conversation${failed === 1 ? "" : "s"} failed. ${count}`);
    else notify("success", `“${label.name}” is on emails from ${address}`, count);
  };

  const choose = async (label: SharedLabel | null) => {
    if (!target) return;
    setOpen(false);
    const remove = label !== null && checkedState(label) === "all";
    try {
      let ids = label?.ids;
      if (!ids) {
        ids = {};
        for (const accountId of accountIds) {
          ids[accountId] = await useLabelStore.getState().ensureLabel(accountId, name);
        }
      }
      const labelName = label?.name ?? name;
      if (target.kind === "threads") await applyToThreads(target.threads, { name: labelName, ids }, remove);
      else await applyToSender(target.accountId, target.address, { id: ids[target.accountId]!, name: labelName }, remove);
    } catch (err) {
      reportError(`Could not use the label “${label?.name ?? name}”`, err);
    }
  };

  const move = (to: number) => {
    setIndex(to);
    listRef.current?.children[to]?.scrollIntoView?.({ block: "nearest" });
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") move(Math.max(0, Math.min(index + 1, rowCount - 1)));
    else if (e.key === "ArrowUp") move(Math.max(index - 1, 0));
    else if (e.key === "Enter") {
      if (!usesFolders && index < rowCount) void choose(matches[index] ?? null);
    } else if (e.key === "Escape") setOpen(false);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const title = !target ? "" : target.kind === "sender"
    ? `Label all emails from ${target.address}`
    : target.threads.length === 1 ? "Label this conversation" : `Label ${target.threads.length} conversations`;

  const rowClass = (selected: boolean) =>
    `flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-sm transition-colors ${
      selected ? "bg-bg-selected text-text-primary" : "text-text-secondary hover:bg-bg-hover"
    }`;

  return (
    <CSSTransition
      in={open}
      timeout={150}
      classNames="modal"
      unmountOnExit
      nodeRef={overlayRef}
      onEnter={() => inputRef.current?.focus()}
    >
      <div
        ref={overlayRef}
        className="fixed inset-0 z-50 flex items-start justify-center pt-[20vh]"
        onClick={(e) => { if (e.target === e.currentTarget) setOpen(false); }}
        onKeyDown={handleKeyDown}
      >
        <div className="glass-backdrop pointer-events-none absolute inset-0" />
        <div
          role="dialog"
          aria-modal="true"
          aria-label={title}
          className="glass-modal relative w-full max-w-md overflow-hidden rounded-lg border border-border-primary bg-bg-primary"
        >
          <div className="truncate px-3 pt-2.5 text-xs text-text-tertiary">{title}</div>
          <div className="flex items-center gap-2 border-b border-border-secondary px-3 py-2">
            <Search size={16} className="shrink-0 text-text-tertiary" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => { setQuery(e.target.value); setIndex(0); }}
              placeholder="Find or create a label"
              aria-label="Find or create a label"
              readOnly={usesFolders}
              className="flex-1 bg-transparent text-sm text-text-primary outline-none placeholder:text-text-tertiary"
            />
          </div>
          {usesFolders ? (
            <p className="px-3 py-4 text-sm text-text-secondary">
              {accountIds.length > 1 ? "One of these accounts" : "This account"} uses folders instead of labels, so an
              email can only be in one. Use Move to Folder instead.
            </p>
          ) : (
            <div ref={listRef} role="listbox" aria-label="Labels" className="max-h-64 overflow-y-auto py-1">
              {matches.map((label, i) => {
                const checked = checkedState(label);
                return (
                  <button
                    key={label.name}
                    role="option"
                    aria-selected={i === index}
                    aria-checked={checked === "some" ? "mixed" : checked === "all"}
                    className={rowClass(i === index)}
                    onClick={() => void choose(label)}
                    onMouseEnter={() => setIndex(i)}
                  >
                    <Tag size={15} className="shrink-0 text-text-tertiary" style={label.colorBg ? { color: label.colorBg } : undefined} />
                    <span className="flex-1 truncate">{label.name}</span>
                    {checked === "all" && <Check size={15} className="shrink-0 text-accent" />}
                    {checked === "some" && <Minus size={15} className="shrink-0 text-accent" />}
                  </button>
                );
              })}
              {canCreate && (
                <button
                  role="option"
                  aria-selected={index === matches.length}
                  className={rowClass(index === matches.length)}
                  onClick={() => void choose(null)}
                  onMouseEnter={() => setIndex(matches.length)}
                >
                  <Plus size={15} className="shrink-0 text-text-tertiary" />
                  <span className="truncate">Create “{name}”</span>
                </button>
              )}
              {rowCount === 0 && (
                <p className="px-3 py-4 text-center text-xs text-text-tertiary">No labels yet. Type a name to create one.</p>
              )}
            </div>
          )}
        </div>
      </div>
    </CSSTransition>
  );
}
