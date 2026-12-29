import { memo, useEffect, useMemo, useRef, useState } from "react";
import { formatFullDate, formatTime } from "@/utils/date";
import { useTimeFormat } from "@/hooks/useTimeFormat";
import { trimMessageBody, trimMessageBodyAgainstPrevious, previewText } from "@/utils/messageTrim";
import { chatBody, dropSignOff } from "@/utils/chatBody";
import { isImage } from "@/utils/fileTypeHelpers";
import { EmailRenderer, type EmailSelectionRequest } from "./EmailRenderer";
import { InlineAttachmentPreview } from "./InlineAttachmentPreview";
import { AttachmentList, useAttachmentViewer, getAttachmentsForMessage } from "./AttachmentList";
import { SenderAvatar } from "./SenderAvatar";
import { AuthBadge } from "./AuthBadge";
import { ReadReceiptBadge } from "./ReadReceiptBadge";
import { OneTimeCodeBanner } from "./OneTimeCodeBanner";
import type { DbMessage } from "@/services/db/messages";
import type { DbAttachment } from "@/services/db/attachments";

import { Tooltip } from "@/components/ui/Tooltip";
import { useTodoRevealInMessage } from "@/hooks/useTodoRevealInMessage";
interface ChatMessageProps {
  message: DbMessage;
  /** Written by the user: a coloured bubble on the right. */
  isMine: boolean;
  /** Follows straight on from the same sender, so the name and picture are not repeated. */
  continues?: boolean;
  /** The day is already said above the message, so only the time is shown. */
  timeOnly?: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  blockImages?: boolean | null;
  senderAllowlisted?: boolean;
  isSpam?: boolean;
  isSearchMatch?: boolean;
  previousSentMessage?: DbMessage;
  highlightTerms?: readonly string[];
  onContextMenu?: (e: React.MouseEvent) => void;
  onSelectionContextMenu?: (request: EmailSelectionRequest) => void;
}

/**
 * Largest picture that is still taken for a signature logo when it only
 * appears in the part of the mail that was trimmed away.
 */
const LOGO_MAX_BYTES = 60_000;

/**
 * One message of the chat view: a bubble as wide as its words, the user's on
 * the right and everyone else's on the left.
 *
 * Only what the sender wrote is in it. Quoted mail, the closing formula, the
 * signature and the client's own fonts are gone; "View full" puts the original
 * back. A designed mail (newsletter, table) would be crushed by a bubble, so
 * it, like the original, gets a plain card across the whole column instead.
 */
export const ChatMessage = memo(function ChatMessage({
  message,
  isMine,
  continues = false,
  timeOnly = false,
  collapsed,
  onToggleCollapse,
  blockImages,
  senderAllowlisted,
  isSpam,
  isSearchMatch,
  previousSentMessage,
  highlightTerms,
  onContextMenu,
  onSelectionContextMenu,
}: ChatMessageProps) {
  useTimeFormat();
  const [showFull, setShowFull] = useState(false);
  const [attachments, setAttachments] = useState<DbAttachment[]>([]);
  const attachmentsLoadedRef = useRef(false);
  const laneRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (collapsed || attachmentsLoadedRef.current) return;
    attachmentsLoadedRef.current = true;
    getAttachmentsForMessage(message.account_id, message.id)
      .then(setAttachments)
      .catch(() => {
        // Non-critical — the message still renders, just without attachments
      });
  }, [collapsed, message.account_id, message.id]);

  const trimmed = useMemo(
    () => dropSignOff(previousSentMessage
      ? trimMessageBodyAgainstPrevious(message.body_html, message.body_text, previousSentMessage.body_html, previousSentMessage.body_text)
      : trimMessageBody(message.body_html, message.body_text), message.from_name),
    [message.from_name, message.body_html, message.body_text, previousSentMessage?.body_html, previousSentMessage?.body_text],
  );

  // A search hit opens the original only when the words are in the part that
  // was trimmed away; otherwise the bubble shows them already
  const hitIsHidden = useMemo(() => {
    if (!isSearchMatch || !trimmed.trimmed || !highlightTerms?.length) return false;
    const shown = previewText(trimmed).toLowerCase();
    const original = previewText({ html: message.body_html, text: message.body_text, trimmed: false, empty: false }).toLowerCase();
    return highlightTerms.some((term) => !shown.includes(term.toLowerCase()) && original.includes(term.toLowerCase()));
  }, [isSearchMatch, highlightTerms, trimmed, message.body_html, message.body_text]);
  useEffect(() => {
    if (hitIsHidden) setShowFull(true);
  }, [hitIsHidden]);

  useTodoRevealInMessage(message, trimmed, () => {
    if (collapsed) onToggleCollapse();
  }, () => setShowFull(true));

  const chat = useMemo(() => (trimmed.html ? chatBody(trimmed.html) : null), [trimmed.html]);
  const bodyHtml = showFull ? message.body_html : chat ? chat.html : null;
  const bodyText = showFull ? message.body_text : trimmed.text?.trim() ?? null;

  // Files the message accounts for already: pictures shown in its text, and
  // logos from a signature that was trimmed away
  const referencedCids = useMemo(() => {
    const cids = cidsIn(bodyHtml);
    if (showFull) return cids;
    const inOriginal = cidsIn(message.body_html);
    for (const { content_id, size } of attachments) {
      if (content_id && inOriginal.has(content_id) && (size ?? 0) <= LOGO_MAX_BYTES) cids.add(content_id);
    }
    return cids;
  }, [bodyHtml, showFull, message.body_html, attachments]);

  const { openAttachment, viewer: attachmentViewer } = useAttachmentViewer(
    message.account_id,
    attachments,
    referencedCids,
  );

  // Nothing to report unless a check failed, so the all-clear waits for the pointer
  const authPassed = /"aggregate"\s*:\s*"pass"/.test(message.auth_results ?? "");
  const pictures = useMemo(() => attachments.filter((a) => isImage(a.mime_type)), [attachments]);
  const inlineAttachments = useMemo(() => attachments.filter((a) => a.content_id), [attachments]);

  const fromDisplay = message.from_name ?? message.from_address ?? "Unknown";

  // A message that is nothing but the mail it quotes — a bare forward, or a
  // reply whose only content was the quote. Showing the quoted newsletter
  // here would bury the conversation; "View full" still has it.
  const forwardOnly = trimmed.empty && trimmed.trimmed;
  // The stored snippet comes from the untrimmed mail, so a folded message
  // would otherwise preview the very quote the trim removed
  const preview = forwardOnly
    ? "Forwarded an email"
    : previewText(trimmed) || message.snippet || "(No message)";

  const inBubble = collapsed || (forwardOnly && !showFull) || (!showFull && !chat?.designed);
  const surface = inBubble
    ? `max-w-[min(80%,680px)] rounded-2xl ${isMine ? "chat-bubble-mine" : isSpam ? "bg-danger/15 text-text-primary" : "chat-bubble-theirs"} ${
        continues ? "" : isMine ? "rounded-tr-md" : "rounded-tl-md"
      }`
    : "w-full rounded-2xl border border-border-primary bg-bg-primary";

  return (
    <div
      className={`group/message flex gap-2 px-4 ${continues ? "pt-1" : "pt-3"}`}
      onContextMenu={onContextMenu}
      data-message-id={message.id}
      data-thread-id={message.thread_id}
      data-account-id={message.account_id}
      data-side={isMine ? "mine" : "theirs"}
    >
      {!isMine && (
        <div className="w-7 shrink-0">
          {!continues && (
            <SenderAvatar
              email={message.from_address}
              name={message.from_name}
              className="w-7 h-7 text-[0.6875rem]"
            />
          )}
        </div>
      )}

      <div ref={laneRef} className={`flex min-w-0 flex-1 flex-col ${isMine ? "items-end" : "items-start"}`}>
        {isMine
          ? <span className="sr-only">You</span>
          : !continues && (
            <span className="mb-1 max-w-full truncate px-1 text-xs font-medium text-text-secondary">{fromDisplay}</span>
          )}

        {!collapsed && <OneTimeCodeBanner message={message} />}

        <div className={`overflow-hidden text-sm ${surface}`} data-chat-surface={inBubble ? "bubble" : "card"}>
          {collapsed ? (
            <button
              onClick={onToggleCollapse}
              aria-expanded={false}
              className={`block w-full truncate px-3.5 py-2 text-left opacity-80 hover:opacity-100 transition-opacity ${forwardOnly ? "italic" : ""}`}
            >
              {preview}
            </button>
          ) : forwardOnly && !showFull ? (
            // Attachments still render below — a forward usually carries them
            <div className="px-3.5 py-2 italic opacity-80">Forwarded an email</div>
          ) : blockImages != null ? (
            <EmailRenderer
              html={bodyHtml}
              text={bodyText}
              blockImages={blockImages}
              senderAddress={message.from_address}
              accountId={message.account_id}
              senderAllowlisted={senderAllowlisted}
              messageId={message.id}
              inlineAttachments={inlineAttachments}
              highlightTerms={isSearchMatch ? highlightTerms : undefined}
              onSelectionContextMenu={onSelectionContextMenu}
              bubble={inBubble ? { mine: isMine, lane: laneRef } : undefined}
            />
          ) : (
            <div className="px-3.5 py-2 text-xs opacity-70">Loading...</div>
          )}
        </div>

        {!collapsed && (
          <div className="max-w-full">
            <InlineAttachmentPreview
              accountId={message.account_id}
              messageId={message.id}
              attachments={pictures}
              referencedCids={referencedCids}
              onAttachmentClick={openAttachment}
            />
            <AttachmentList
              accountId={message.account_id}
              messageId={message.id}
              attachments={attachments}
              referencedCids={referencedCids}
              onOpenAttachment={openAttachment}
              compact
            />
            {attachmentViewer}
          </div>
        )}

        {/* The controls wait for the pointer or the keyboard, so at rest there is only the time */}
        <div className={`mt-0.5 flex h-4 items-center gap-1.5 px-1 text-[0.625rem] text-text-tertiary ${isMine ? "flex-row-reverse" : ""}`}>
          <span className="whitespace-nowrap">{timeOnly ? formatTime(message.date) : formatFullDate(message.date)}</span>
          {!authPassed && <AuthBadge authResults={message.auth_results} />}
          <ReadReceiptBadge message={message} isOwnMessage={isMine} />
          {!collapsed && (
            <span className="flex items-center gap-2 opacity-0 transition-opacity group-hover/message:opacity-100 focus-within:opacity-100">
              {authPassed && <AuthBadge authResults={message.auth_results} />}
              {(trimmed.trimmed || showFull) && (
                <Tooltip content={showFull ? "Hide quotes and signature again" : "Show the original mail with quotes and signature"}><button
                  onClick={() => setShowFull((v) => !v)}
                  className="text-accent hover:underline"
                >
                  {showFull ? "View trimmed" : "View full"}
                </button></Tooltip>
              )}
              <Tooltip content="Collapse this message"><button
                onClick={onToggleCollapse}
                className="hover:text-text-secondary hover:underline"
              >
                Collapse
              </button></Tooltip>
            </span>
          )}
        </div>
      </div>
    </div>
  );
});

function cidsIn(html: string | null): Set<string> {
  return new Set(Array.from((html ?? "").matchAll(/\bcid:([^"'\s)]+)/gi), (match) => match[1]!));
}
