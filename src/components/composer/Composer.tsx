import { useCallback, useEffect, useRef, useState } from "react";
import { notify, reportError } from "@/stores/toastStore";
import { CSSTransition } from "react-transition-group";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import Image from "@tiptap/extension-image";
import { Clock, Maximize2, Minimize2, ExternalLink, CheckCheck } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { AddressInput } from "./AddressInput";
import { EditorToolbar } from "./EditorToolbar";
import { AiAssistPanel } from "./AiAssistPanel";
import { AttachmentPicker } from "./AttachmentPicker";
import { ScheduleSendDialog } from "./ScheduleSendDialog";
import { SignatureSelector } from "./SignatureSelector";
import { TemplatePicker } from "./TemplatePicker";
import { FromSelector } from "./FromSelector";
import { useComposerStore } from "@/stores/composerStore";
import { useAccountStore } from "@/stores/accountStore";
import { useShortcutStore } from "@/stores/shortcutStore";
import { matchesKey } from "@/utils/shortcutKeys";
import { deleteDraft as deleteDraftAction } from "@/services/emailActions";
import { sendAfterUndoDelay } from "@/services/composer/pendingSend";
import { buildRawEmail } from "@/utils/emailBuilder";
import { getSetting } from "@/services/db/settings";
import { insertScheduledEmail } from "@/services/db/scheduledEmails";
import { getDefaultSignature } from "@/services/db/signatures";
import { collectIdentities, identitiesForAccount, type Identity } from "@/services/accounts/identities";
import { resolveFromAddress } from "@/utils/resolveFromAddress";
import {
  startAutoSave,
  stopAutoSave,
  finishAutoSave,
  cancelAutoSave,
} from "@/services/composer/draftAutoSave";
import { resolveReplyHeaders, resolveSenderName } from "@/services/composer/outgoingHeaders";
import { popOutComposer } from "@/services/composer/popOut";
import { getTemplatesForAccount, type DbTemplate } from "@/services/db/templates";
import { readFileAsBase64 } from "@/utils/fileUtils";
import { interpolateVariables } from "@/utils/templateVariables";
import { sanitizeHtml } from "@/utils/sanitize";
import { appendSignature } from "@/utils/signatureBlock";
import { formatDateTime } from "@/utils/date";

import { Tooltip } from "@/components/ui/Tooltip";
export function Composer() {
  // Individual selectors — only re-render when each specific value changes
  const isOpen = useComposerStore((s) => s.isOpen);
  const mode = useComposerStore((s) => s.mode);
  const to = useComposerStore((s) => s.to);
  const cc = useComposerStore((s) => s.cc);
  const bcc = useComposerStore((s) => s.bcc);
  const subject = useComposerStore((s) => s.subject);
  const showCcBcc = useComposerStore((s) => s.showCcBcc);
  const fromEmail = useComposerStore((s) => s.fromEmail);
  const viewMode = useComposerStore((s) => s.viewMode);
  const signatureHtml = useComposerStore((s) => s.signatureHtml);
  const isSaving = useComposerStore((s) => s.isSaving);
  const lastSavedAt = useComposerStore((s) => s.lastSavedAt);
  // Note: bodyHtml intentionally NOT subscribed — TipTap manages its own editor state.
  // Subscribing would cause full re-renders on every keystroke.
  const closeComposer = useComposerStore((s) => s.closeComposer);
  const setTo = useComposerStore((s) => s.setTo);
  const setCc = useComposerStore((s) => s.setCc);
  const setBcc = useComposerStore((s) => s.setBcc);
  const setSubject = useComposerStore((s) => s.setSubject);
  const setShowCcBcc = useComposerStore((s) => s.setShowCcBcc);
  const setFromEmail = useComposerStore((s) => s.setFromEmail);
  const setViewMode = useComposerStore((s) => s.setViewMode);
  const addAttachment = useComposerStore((s) => s.addAttachment);
  const requestReadReceipt = useComposerStore((s) => s.requestReadReceipt);
  const composeSession = useComposerStore((s) => s.composeSession);
  const setRequestReadReceipt = useComposerStore((s) => s.setRequestReadReceipt);

  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const accounts = useAccountStore((s) => s.accounts);
  const composerAccountId = useComposerStore((s) => s.accountId);
  const setComposerAccountId = useComposerStore((s) => s.setAccountId);
  const keyMap = useShortcutStore((s) => s.keyMap);
  // A reply carries the mailbox that holds its thread; new mail uses the
  // account currently selected in the sidebar.
  const sendAccountId = composerAccountId ?? activeAccountId;
  const sendAccount = accounts.find((a) => a.id === sendAccountId);
  const sendingRef = useRef(false);
  const [showSchedule, setShowSchedule] = useState(false);
  const [showAiAssist, setShowAiAssist] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [identities, setIdentities] = useState<Identity[]>([]);
  const templateShortcutsRef = useRef<DbTemplate[]>([]);
  const dragCounterRef = useRef(0);
  const overlayRef = useRef<HTMLDivElement | null>(null);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: { openOnClick: false },
      }),
      Placeholder.configure({
        placeholder: "Write your message...",
      }),
      Image.configure({
        inline: true,
        allowBase64: true,
      }),
    ],
    content: useComposerStore.getState().bodyHtml,
    onUpdate: ({ editor: ed }) => {
      useComposerStore.getState().setBodyHtml(ed.getHTML());

      // Check for template shortcut triggers
      const templates = templateShortcutsRef.current;
      if (templates.length === 0) return;

      const text = ed.state.doc.textContent;
      for (const tmpl of templates) {
        if (!tmpl.shortcut) continue;
        if (text.endsWith(tmpl.shortcut)) {
          // Delete the shortcut text and insert template body with variables resolved
          const { from } = ed.state.selection;
          const deleteFrom = from - tmpl.shortcut.length;
          if (deleteFrom >= 0) {
            const state = useComposerStore.getState();
            const accountStore = useAccountStore.getState();
            const account = accountStore.accounts.find(
              (a) => a.id === (state.accountId ?? accountStore.activeAccountId),
            );
            interpolateVariables(tmpl.body_html, {
              recipientEmail: state.to[0],
              senderEmail: state.fromEmail ?? account?.email,
              senderName: account?.displayName ?? undefined,
              subject: state.subject || undefined,
            }).then((resolved) => {
              ed.chain()
                .deleteRange({ from: deleteFrom, to: from })
                .insertContent(resolved)
                .run();
            });
            if (tmpl.subject && !state.subject) {
              setSubject(tmpl.subject);
            }
          }
          break;
        }
      }
    },
    editorProps: {
      attributes: {
        class:
          "prose prose-sm max-w-none px-4 py-3 min-h-[200px] focus:outline-none text-text-primary",
      },
      handleKeyDown: (_view, event) => {
        if (!editor) return false;
        if (matchesKey(keyMap["composer.bold"], event)) {
          event.preventDefault();
          editor.chain().focus().toggleBold().run();
          return true;
        }
        if (matchesKey(keyMap["composer.italic"], event)) {
          event.preventDefault();
          editor.chain().focus().toggleItalic().run();
          return true;
        }
        if (matchesKey(keyMap["composer.underline"], event)) {
          event.preventDefault();
          editor.chain().focus().toggleUnderline().run();
          return true;
        }
        return false;
      },
      handleDrop: (_view, event) => {
        // Prevent TipTap from handling file drops as inline content.
        // Returning true stops TipTap's Image extension from intercepting the drop,
        // allowing the event to bubble up to the composer's onDrop for attachment handling.
        if (event.dataTransfer?.files?.length) {
          return true;
        }
        return false;
      },
    },
  });

  // The editor instance outlives any single message — the composer component
  // stays mounted and only its overlay unmounts. Without this, opening a new
  // compose or reply keeps whatever was typed last, and a reply's quoted body
  // never reaches the editor at all.
  useEffect(() => {
    if (!editor || !isOpen) return;
    const body = useComposerStore.getState().bodyHtml;
    editor.commands.setContent(body || "");
    // Text goes above the quote in a reply, at the end in a new message
    editor.commands.focus(body ? "start" : "end");
    // Panels belong to the message that opened them
    setShowAiAssist(false);
    setShowSchedule(false);
  }, [editor, isOpen, composeSession]);

  // Every address the user can send from, across all mailboxes
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    collectIdentities(accounts).then((all) => {
      if (!cancelled) setIdentities(all);
    }).catch((err) => {
      console.error("Failed to load send identities:", err);
    });
    return () => { cancelled = true; };
  }, [isOpen, accounts]);

  // Load signature and templates for the sending mailbox
  useEffect(() => {
    if (!isOpen || !sendAccountId) return;
    let cancelled = false;

    Promise.all([
      getDefaultSignature(sendAccountId),
      getTemplatesForAccount(sendAccountId),
    ]).then(([sig, templates]) => {
      if (cancelled) return;
      const store = useComposerStore.getState();

      if (sig) {
        store.setSignatureHtml(sig.body_html);
        store.setSignatureId(sig.id);
      }

      templateShortcutsRef.current = templates.filter((t) => t.shortcut);
    });

    return () => { cancelled = true; };
  }, [isOpen, sendAccountId]);

  // Resolve the From address once the identities are known
  useEffect(() => {
    if (!isOpen || identities.length === 0) return;
    const store = useComposerStore.getState();
    if (store.fromEmail) return;

    const mine = identitiesForAccount(identities, sendAccountId);
    if (mine.length === 0) return;

    if (store.mode === "reply" || store.mode === "replyAll" || store.mode === "forward") {
      // Reply from the address the mail was delivered to, falling back to the
      // account's default alias when none of ours was addressed.
      const resolved = resolveFromAddress(mine, store.originalRecipients);
      if (resolved) store.setFromEmail(resolved.email);
    } else {
      // The identity picked in the account switcher wins over the account's
      // own default, so "send as hello@..." sticks between messages.
      const chosen = useAccountStore.getState().activeAliasEmail;
      const preferred =
        (chosen ? mine.find((i) => i.email === chosen) : undefined) ??
        mine.find((i) => i.isDefault) ??
        mine.find((i) => i.isPrimary) ??
        mine[0];
      if (preferred) store.setFromEmail(preferred.email);
    }
  }, [isOpen, identities, sendAccountId]);

  // Start/stop draft auto-save
  useEffect(() => {
    if (!isOpen || !sendAccountId) return;
    startAutoSave(sendAccountId);
    return () => { stopAutoSave(); };
  }, [isOpen, sendAccountId]);

  // Apply the "request read receipts by default" setting on open
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    getSetting("read_receipt_request_default").then((value) => {
      if (!cancelled && value === "true") {
        useComposerStore.getState().setRequestReadReceipt(true);
      }
    });
    return () => { cancelled = true; };
  }, [isOpen]);

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current++;
    if (e.dataTransfer.types.includes("Files")) {
      setIsDragging(true);
    }
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current--;
    if (dragCounterRef.current === 0) {
      setIsDragging(false);
    }
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
  }, []);

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = 0;
    setIsDragging(false);

    const files = e.dataTransfer.files;
    if (!files || files.length === 0) return;

    for (const file of Array.from(files)) {
      const content = await readFileAsBase64(file);
      addAttachment({
        id: crypto.randomUUID(),
        file,
        filename: file.name,
        mimeType: file.type || "application/octet-stream",
        size: file.size,
        content,
      });
    }
  }, [addAttachment]);

  const getFullHtml = useCallback(
    () => appendSignature(editor?.getHTML() ?? "", signatureHtml),
    [editor, signatureHtml],
  );

  const handleSend = useCallback(async () => {
    if (!sendAccountId || !sendAccount || sendingRef.current) return;
    const state = useComposerStore.getState();
    if (state.to.length === 0) return;

    sendingRef.current = true;
    cancelAutoSave();

    try {
      const html = getFullHtml();
      const senderEmail = state.fromEmail ?? sendAccount.email;
      const raw = buildRawEmail({
        from: senderEmail,
        fromName: await resolveSenderName(sendAccountId, senderEmail, sendAccount),
        to: state.to,
        cc: state.cc.length > 0 ? state.cc : undefined,
        bcc: state.bcc.length > 0 ? state.bcc : undefined,
        subject: state.subject,
        htmlBody: html,
        ...(await resolveReplyHeaders(sendAccountId, state.mode, state.inReplyToMessageId)),
        threadId: state.threadId ?? undefined,
        requestReadReceipt: state.requestReadReceipt || undefined,
        attachments: state.attachments.length > 0
          ? state.attachments.map((a) => ({
              filename: a.filename,
              mimeType: a.mimeType,
              content: a.content,
            }))
          : undefined,
      });

      await sendAfterUndoDelay({
        accountId: sendAccountId,
        raw,
        draft: {
          mode: state.mode,
          to: state.to,
          cc: state.cc,
          bcc: state.bcc,
          subject: state.subject,
          bodyHtml: editor?.getHTML() ?? "",
          threadId: state.threadId,
          inReplyToMessageId: state.inReplyToMessageId,
          originalRecipients: state.originalRecipients,
          fromEmail: senderEmail,
          accountId: sendAccountId,
          draftId: state.draftId,
          attachments: state.attachments,
          requestReadReceipt: state.requestReadReceipt,
        },
      });
      closeComposer();
    } catch (err) {
      reportError("Email not sent", err);
      startAutoSave(sendAccountId);
    } finally {
      // Only guards this one hand-over. The next message must be free to go
      // while this one waits out its undo delay.
      sendingRef.current = false;
    }
  }, [sendAccountId, sendAccount, closeComposer, getFullHtml, editor]);

  // Caught before the editor sees it: TipTap answers ⌘↩ with a line break
  useEffect(() => {
    if (!isOpen || showSchedule) return;
    const handler = (e: KeyboardEvent) => {
      if (!matchesKey(useShortcutStore.getState().keyMap["app.send"], e)) return;
      e.preventDefault();
      e.stopPropagation();
      void handleSend();
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [isOpen, showSchedule, handleSend]);

  const handleSchedule = useCallback(async (scheduledAt: number) => {
    if (!sendAccountId || !sendAccount) return;
    const state = useComposerStore.getState();
    if (state.to.length === 0) return;

    const html = getFullHtml();

    const attachmentData = state.attachments.length > 0
      ? JSON.stringify(state.attachments.map((a) => ({
          filename: a.filename,
          mimeType: a.mimeType,
          content: a.content,
        })))
      : null;

    // Before the insert, so no save lands after the draft is deleted
    cancelAutoSave();
    try {
      await insertScheduledEmail({
        accountId: sendAccountId,
        fromEmail: state.fromEmail ?? sendAccount.email,
        toAddresses: state.to.join(", "),
        ccAddresses: state.cc.length > 0 ? state.cc.join(", ") : null,
        bccAddresses: state.bcc.length > 0 ? state.bcc.join(", ") : null,
        subject: state.subject,
        bodyHtml: html,
        // The sender adds reply headers to whatever carries an original
        replyToMessageId: state.mode === "forward" ? null : state.inReplyToMessageId,
        threadId: state.threadId,
        scheduledAt,
        attachments: attachmentData,
        requestReadReceipt: state.requestReadReceipt,
      });
    } catch (err) {
      reportError("Email not scheduled", err);
      startAutoSave(sendAccountId);
      return;
    }
    notify(
      "success",
      `Scheduled for ${formatDateTime(scheduledAt * 1000)}`,
      "Edit or delete it in Settings > Composing.",
    );

    // Delete the draft if exists
    if (state.draftId) {
      try {
        await deleteDraftAction(sendAccountId, state.draftId);
      } catch { /* ignore */ }
    }

    setShowSchedule(false);
    closeComposer();
  }, [sendAccountId, sendAccount, closeComposer, getFullHtml]);

  const handleDiscard = useCallback(async () => {
    cancelAutoSave();
    // Delete the draft if it was saved
    const currentDraftId = useComposerStore.getState().draftId;
    if (currentDraftId && sendAccountId) {
      try {
        await deleteDraftAction(sendAccountId, currentDraftId);
      } catch { /* ignore */ }
    }
    closeComposer();
  }, [sendAccountId, closeComposer]);

  const handlePopOutComposer = useCallback(async () => {
    const { subject: title, composeSession: session } = useComposerStore.getState();
    let moved = false;
    try {
      moved = await popOutComposer(title || "New Message", async () => {
        await finishAutoSave();
        const state = useComposerStore.getState();
        if (!state.isOpen || state.composeSession !== session) return null;
        return {
          mode: state.mode,
          to: state.to,
          cc: state.cc,
          bcc: state.bcc,
          subject: state.subject,
          bodyHtml: editor?.getHTML() ?? "",
          threadId: state.threadId,
          inReplyToMessageId: state.inReplyToMessageId,
          originalRecipients: state.originalRecipients,
          fromEmail: state.fromEmail,
          // The popped-out window must send through the same mailbox
          accountId: sendAccountId,
          draftId: state.draftId,
          attachments: state.attachments,
          requestReadReceipt: state.requestReadReceipt,
        };
      });
    } catch (err) {
      reportError("Could not open the composer window", err);
    }
    if (moved) {
      cancelAutoSave();
      closeComposer();
    } else if (useComposerStore.getState().isOpen && sendAccountId) {
      startAutoSave(sendAccountId);
    }
  }, [editor, sendAccountId, closeComposer]);

  const isFullpage = viewMode === "fullpage";

  const modeLabel =
    mode === "reply"
      ? "Reply"
      : mode === "replyAll"
        ? "Reply All"
        : mode === "forward"
          ? "Forward"
          : "New Message";

  const savedLabel = isSaving
    ? "Saving..."
    : lastSavedAt
      ? "Draft saved"
      : null;

  return (
    <CSSTransition nodeRef={overlayRef} in={isOpen} timeout={200} classNames="slide-up" unmountOnExit>
    <div ref={overlayRef} className={`fixed inset-0 z-50 flex ${isFullpage ? "items-stretch justify-center p-4" : "items-end justify-center pb-4"} pointer-events-none`}>
      {/* Backdrop */}
      <div
        className="absolute inset-0 pointer-events-auto backdrop-animate"
        onClick={closeComposer}
      />

      {/* Composer window */}
      <div
        className={`relative bg-bg-primary border rounded-lg glass-modal pointer-events-auto flex flex-col slide-up-panel ${
          isFullpage ? "w-full h-full max-w-5xl" : "w-full max-w-2xl max-h-[80vh]"
        } ${isDragging ? "border-accent border-2" : "border-border-primary"}`}
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
      >
        {isDragging && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-accent/10 rounded-lg pointer-events-none">
            <span className="text-sm font-medium text-accent">Drop files to attach</span>
          </div>
        )}

        {/* Header */}
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-border-primary bg-bg-secondary rounded-t-lg">
          <span className="text-sm font-medium text-text-primary">
            {modeLabel}
          </span>
          <div className="flex items-center gap-1">
            <Tooltip content={isFullpage ? "Collapse" : "Expand"}><button
              onClick={() => setViewMode(isFullpage ? "modal" : "fullpage")}
              className="text-text-tertiary hover:text-text-primary p-1 rounded transition-colors"

            >
              {isFullpage ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button></Tooltip>
            <Tooltip content="Open in new window"><button
              onClick={handlePopOutComposer}
              className="text-text-tertiary hover:text-text-primary p-1 rounded transition-colors"

            >
              <ExternalLink size={14} />
            </button></Tooltip>
            <button
              onClick={closeComposer}
              className="text-text-tertiary hover:text-text-primary text-lg leading-none p-1"
            >
              ×
            </button>
          </div>
        </div>

        {/* Address fields */}
        <div className="px-3 py-2 space-y-1.5 border-b border-border-secondary">
          <FromSelector
            identities={identities}
            selectedEmail={fromEmail ?? sendAccount?.email ?? ""}
            selectedAccountId={sendAccountId}
            onChange={(identity) => {
              // Picking another mailbox's address sends through that mailbox
              setComposerAccountId(identity.accountId);
              setFromEmail(identity.email);
            }}
          />
          <AddressInput label="To" addresses={to} onChange={setTo} />
          {showCcBcc ? (
            <>
              <AddressInput label="Cc" addresses={cc} onChange={setCc} />
              <AddressInput label="Bcc" addresses={bcc} onChange={setBcc} />
            </>
          ) : (
            <button
              onClick={() => setShowCcBcc(true)}
              className="text-xs text-accent hover:text-accent-hover ml-10"
            >
              Cc / Bcc
            </button>
          )}
        </div>

        {/* Subject */}
        <div className="px-3 py-1.5 border-b border-border-secondary">
          <div className="flex items-center gap-2">
            <span className="text-xs text-text-tertiary w-8 shrink-0">
              Sub
            </span>
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Subject"
              className="flex-1 bg-transparent text-sm text-text-primary outline-none placeholder:text-text-tertiary"
            />
          </div>
        </div>

        {/* Editor toolbar */}
        <EditorToolbar
          editor={editor}
          onToggleAiAssist={() => setShowAiAssist(!showAiAssist)}
          aiAssistOpen={showAiAssist}
        />

        {/* AI Assist Panel */}
        {showAiAssist && (
          <AiAssistPanel
            editor={editor}
            isReplyMode={mode === "reply" || mode === "replyAll"}
          />
        )}

        {/* Editor */}
        <div className="flex-1 overflow-y-auto">
          <EditorContent editor={editor} />
          {signatureHtml && (
            <div
              className="px-4 py-2 border-t border-border-secondary text-xs text-text-tertiary"
              dangerouslySetInnerHTML={{ __html: sanitizeHtml(signatureHtml) }}
            />
          )}
        </div>

        {/* Attachments */}
        <div className="border-t border-border-secondary">
          <AttachmentPicker />
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-4 py-2.5 border-t border-border-primary bg-bg-secondary rounded-b-lg">
          <div className="flex items-center gap-3">
            <div className="text-xs text-text-tertiary">
              {fromEmail ?? sendAccount?.email ?? "No account"}
            </div>
            {savedLabel && (
              <span className={`text-xs text-text-tertiary italic transition-opacity duration-200 ${isSaving ? "animate-pulse" : ""}`}>
                {savedLabel}
              </span>
            )}
            <SignatureSelector />
            <TemplatePicker editor={editor} />
            <Tooltip content={requestReadReceipt
                  ? "Read receipt will be requested"
                  : "Request read receipt"}><button
              onClick={() => setRequestReadReceipt(!requestReadReceipt)}
              className={`p-1 rounded transition-colors ${
                requestReadReceipt
                  ? "text-accent hover:text-accent-hover"
                  : "text-text-tertiary hover:text-text-primary"
              }`}

            >
              <CheckCheck size={14} />
            </button></Tooltip>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              onClick={handleDiscard}
            >
              Discard
            </Button>
            <div className="flex items-center">
              <button
                onClick={handleSend}
                disabled={to.length === 0}
                className="px-4 py-1.5 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded-l-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Send
              </button>
              <Tooltip content="Schedule send"><button
                onClick={() => setShowSchedule(true)}
                disabled={to.length === 0}
                className="px-2 py-1.5 text-white bg-accent hover:bg-accent-hover border-l border-white/20 rounded-r-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"

              >
                <Clock size={12} />
              </button></Tooltip>
            </div>
          </div>
        </div>
      </div>

      {showSchedule && (
        <ScheduleSendDialog
          onSchedule={handleSchedule}
          onClose={() => setShowSchedule(false)}
        />
      )}
    </div>
    </CSSTransition>
  );
}
