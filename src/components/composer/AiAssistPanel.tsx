import { useState, useEffect } from "react";
import type { Editor } from "@tiptap/react";
import { Wand2, Sparkles, ArrowDown, Briefcase } from "lucide-react";
import { isAiAvailable } from "@/services/ai/providerManager";
import {
  composeFromPrompt,
  generateReply,
  transformText,
  type TransformType,
} from "@/services/ai/aiService";
import { getMessagesForThread } from "@/services/db/messages";
import { useAccountStore } from "@/stores/accountStore";
import { useComposerStore } from "@/stores/composerStore";
import { splitAtQuote } from "@/utils/splitAtQuote";

interface AiAssistPanelProps {
  editor: Editor | null;
  isReplyMode: boolean;
}

export function AiAssistPanel({ editor, isReplyMode }: AiAssistPanelProps) {
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [available, setAvailable] = useState<boolean | null>(null);
  const setBodyHtml = useComposerStore((s) => s.setBodyHtml);
  const threadId = useComposerStore((s) => s.threadId);
  const composerAccountId = useComposerStore((s) => s.accountId);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const accountId = composerAccountId ?? activeAccountId;

  // Check availability on mount
  useEffect(() => {
    isAiAvailable().then(setAvailable);
  }, []);

  if (available === null) return null;
  if (!available) return null;

  // Replaces what the user wrote; mail quoted below it stays as it was
  const applyToEditor = (html: string) => {
    if (!editor) return;
    const { quote } = splitAtQuote(editor.getHTML());
    editor.chain().focus().setContent(html + (quote ? `<p></p>${quote}` : "")).run();
    setBodyHtml(editor.getHTML());
  };

  const handleCompose = async () => {
    if (!prompt.trim() || loading) return;
    setLoading(true);
    setError(null);
    try {
      const result = await composeFromPrompt(prompt.trim());
      applyToEditor(result);
      setPrompt("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI generation failed");
    } finally {
      setLoading(false);
    }
  };

  const handleGenerateReply = async () => {
    if (loading || !threadId || !accountId) return;
    setLoading(true);
    setError(null);
    try {
      const messages = await getMessagesForThread(accountId, threadId);
      if (messages.length === 0) throw new Error("This conversation is no longer available");
      const result = await generateReply(messages, prompt.trim() || undefined);
      applyToEditor(result);
      setPrompt("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI generation failed");
    } finally {
      setLoading(false);
    }
  };

  const handleTransform = async (type: TransformType) => {
    if (!editor || loading) return;
    const html = splitAtQuote(editor.getHTML()).own;
    if (!html.replace(/<[^>]*>/g, "").trim()) return;
    setLoading(true);
    setError(null);
    try {
      const result = await transformText(html, type);
      applyToEditor(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI transform failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="px-3 py-2 border-b border-border-secondary bg-accent/5">
      <div className="flex items-center gap-2 mb-2">
        <Sparkles size={12} className="text-accent" />
        <span className="text-xs font-medium text-accent">AI Assist</span>
      </div>

      {/* Prompt input */}
      <div className="flex items-center gap-2 mb-2">
        <input
          type="text"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              if (isReplyMode) handleGenerateReply();
              else handleCompose();
            }
          }}
          placeholder={isReplyMode ? "Instructions for reply (optional)..." : "Describe what to write..."}
          className="flex-1 px-2 py-1 text-xs bg-bg-tertiary border border-border-primary rounded outline-none focus:border-accent text-text-primary placeholder:text-text-tertiary"
          disabled={loading}
        />
        {isReplyMode ? (
          <button
            onClick={handleGenerateReply}
            disabled={loading || !threadId}
            className="px-2 py-1 text-xs bg-accent text-white rounded hover:bg-accent-hover transition-colors disabled:opacity-50 flex items-center gap-1"
          >
            {loading ? "..." : "Generate Reply"}
          </button>
        ) : (
          <button
            onClick={handleCompose}
            disabled={loading || !prompt.trim()}
            className="px-2 py-1 text-xs bg-accent text-white rounded hover:bg-accent-hover transition-colors disabled:opacity-50 flex items-center gap-1"
          >
            {loading ? "..." : "Generate"}
          </button>
        )}
      </div>

      {/* Quick actions */}
      <div className="flex items-center gap-1.5">
        <span className="text-xs text-text-tertiary mr-1">Transform:</span>
        <QuickAction
          icon={<Wand2 size={11} />}
          label="Improve"
          onClick={() => handleTransform("improve")}
          disabled={loading}
        />
        <QuickAction
          icon={<ArrowDown size={11} />}
          label="Shorter"
          onClick={() => handleTransform("shorten")}
          disabled={loading}
        />
        <QuickAction
          icon={<Briefcase size={11} />}
          label="Formal"
          onClick={() => handleTransform("formalize")}
          disabled={loading}
        />
      </div>

      {error && (
        <p className="text-xs text-danger mt-1">{error}</p>
      )}
    </div>
  );
}

function QuickAction({
  icon,
  label,
  onClick,
  disabled,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  disabled: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="flex items-center gap-1 px-2 py-0.5 text-xs text-text-secondary hover:text-text-primary bg-bg-tertiary hover:bg-bg-hover rounded border border-border-primary transition-colors disabled:opacity-50"
    >
      {icon}
      {label}
    </button>
  );
}
