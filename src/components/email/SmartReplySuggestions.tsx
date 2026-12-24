import { useState, useCallback, useRef, useEffect } from "react";
import { Sparkles, RefreshCw } from "lucide-react";
import { isAiAvailable } from "@/services/ai/providerManager";
import { generateSmartReplies } from "@/services/ai/aiService";
import { isTemporaryAiUnavailableError } from "@/services/ai/errors";
import { conversationBasis } from "@/services/ai/threadPrompt";
import { deleteAiCache } from "@/services/db/aiCache";
import { useComposerStore } from "@/stores/composerStore";
import { recipientHeadersFromMessages } from "@/utils/resolveFromAddress";
import { latestIncomingMessage, resolveReplyRecipients } from "@/utils/replyRecipients";
import { useOwnAddresses } from "@/hooks/useOwnAddresses";
import type { DbMessage } from "@/services/db/messages";

import { Tooltip } from "@/components/ui/Tooltip";
interface SmartReplySuggestionsProps {
  threadId: string;
  accountId: string;
  messages: DbMessage[];
  noReply?: boolean;
}

export function SmartReplySuggestions({ threadId, accountId, messages, noReply }: SmartReplySuggestionsProps) {
  const ownAddresses = useOwnAddresses([accountId]);
  const [replies, setReplies] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [available, setAvailable] = useState(false);
  const [temporarilyUnavailable, setTemporarilyUnavailable] = useState(false);
  const checkedRef = useRef(false);
  // The conversation state a request is out for, so a new message starts its own
  const loadingRef = useRef<string | null>(null);
  const openComposer = useComposerStore((s) => s.openComposer);

  useEffect(() => {
    if (checkedRef.current) return;
    checkedRef.current = true;
    isAiAvailable().then(setAvailable);
  }, []);

  // Suggestions answer the newest message, so a new one replaces them
  const basis = conversationBasis(messages);
  const basisRef = useRef(basis);
  basisRef.current = basis;
  useEffect(() => {
    setReplies(null);
  }, [basis]);

  const loadReplies = useCallback(async () => {
    if (loadingRef.current === basis) return;
    loadingRef.current = basis;
    setLoading(true);
    setTemporarilyUnavailable(false);
    try {
      const result = await generateSmartReplies(threadId, accountId, messages);
      if (basisRef.current === basis) setReplies(result);
    } catch (err) {
      if (isTemporaryAiUnavailableError(err)) setTemporarilyUnavailable(true);
      else console.error("Failed to generate smart replies:", err);
    } finally {
      if (loadingRef.current === basis) {
        loadingRef.current = null;
        setLoading(false);
      }
    }
  }, [threadId, accountId, messages, basis]);

  // Auto-load when available
  useEffect(() => {
    if (!available || messages.length === 0 || replies !== null) return;
    loadReplies();
  }, [available, messages.length, replies, loadReplies]);

  const handleRefresh = useCallback(async () => {
    await deleteAiCache(accountId, threadId, "smart_replies");
    setReplies(null);
    setLoading(true);
    setTemporarilyUnavailable(false);
    try {
      const result = await generateSmartReplies(threadId, accountId, messages);
      setReplies(result);
    } catch (err) {
      if (isTemporaryAiUnavailableError(err)) setTemporarilyUnavailable(true);
      else console.error("Failed to refresh smart replies:", err);
    } finally {
      setLoading(false);
    }
  }, [threadId, accountId, messages]);

  const handleReplyClick = useCallback((replyText: string) => {
    const targetMessage = latestIncomingMessage(messages, ownAddresses) ?? messages[messages.length - 1];
    if (!targetMessage) return;
    const { to } = resolveReplyRecipients(targetMessage, "reply", ownAddresses);
    openComposer({
      mode: "reply",
      to,
      subject: `Re: ${targetMessage.subject ?? ""}`,
      bodyHtml: `<p>${replyText}</p>`,
      threadId: targetMessage.thread_id,
      inReplyToMessageId: targetMessage.id,
      originalRecipients: recipientHeadersFromMessages(messages),
      accountId,
    });
  }, [messages, accountId, openComposer, ownAddresses]);

  if (!available || messages.length === 0 || noReply) return null;

  return (
    <div className="mx-4 my-2 p-3 rounded-lg bg-accent/5 border border-accent/20">
      <div className="flex items-center gap-2 mb-2">
        <Sparkles size={14} className="text-accent shrink-0" />
        <span className="text-xs font-medium text-accent flex-1">Quick Replies</span>
        <Tooltip content="Refresh suggestions"><button
          onClick={handleRefresh}
          className="p-0.5 text-text-tertiary hover:text-accent transition-colors"

        >
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
        </button></Tooltip>
      </div>
      {loading && !replies && (
        <div className="flex items-center gap-2 text-text-tertiary">
          <div className="w-3 h-3 border-2 border-accent/30 border-t-accent rounded-full animate-spin" />
          <span className="text-xs">Generating suggestions...</span>
        </div>
      )}
      {temporarilyUnavailable && !loading && (
        <p className="text-xs text-text-tertiary">Suggestions are temporarily unavailable. Try again shortly.</p>
      )}
      {replies && (
        <div className="flex flex-wrap gap-2">
          {replies.map((reply, i) => (
            <Tooltip content={reply}><button
              key={i}
              onClick={() => handleReplyClick(reply)}
              className="px-3 py-1.5 text-xs text-text-primary bg-bg-primary border border-border-primary rounded-full hover:bg-bg-hover hover:border-accent/40 transition-colors max-w-[280px] truncate"

            >
              {reply}
            </button></Tooltip>
          ))}
        </div>
      )}
    </div>
  );
}
