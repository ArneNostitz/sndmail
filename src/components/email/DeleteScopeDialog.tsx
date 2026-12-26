import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { useDeleteScopeStore, type DeleteScope, type DeleteScopeQuestion } from "@/stores/deleteScopeStore";

/** Asks what a normal delete should take, until the answer is remembered. */
export function DeleteScopeDialog() {
  const question = useDeleteScopeStore((s) => s.question);
  return question ? <Question question={question} /> : null;
}

function Question({ question }: { question: DeleteScopeQuestion }) {
  const answer = useDeleteScopeStore((s) => s.answer);
  const [remember, setRemember] = useState(false);
  const one = question.conversations === 1;

  // The dialog has the keyboard: a mail shortcut must not reach the list
  // behind it. Tab, Enter and Space are the browser's own and still work.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        answer(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [answer]);

  const choose = (scope: DeleteScope) => answer({ scope, remember });

  return (
    <Modal isOpen onClose={() => answer(null)} title="What should Delete take?" width="w-full max-w-md mx-4" zIndex="z-[200]">
      <div className="px-4 py-3 space-y-3 text-sm text-text-secondary">
        <p>
          {one
            ? `This conversation has ${question.emails} emails.`
            : `These ${question.conversations} conversations have ${question.emails} emails in total.`}
          {one && question.sender ? ` The newest is from ${question.sender}.` : ""}
        </p>
        <p className="text-xs text-text-tertiary">
          Hold ⌥ while deleting to always take the whole conversation. Deleted emails go to Trash.
        </p>
        <label className="flex items-center gap-2 text-xs text-text-primary">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="accent-accent" />
          Remember my selection
        </label>
        {remember && (
          <p className="text-xs text-text-tertiary">You can change this later in Settings → Composing → Behavior.</p>
        )}
      </div>
      <div className="px-4 py-3 border-t border-border-primary flex justify-end gap-2">
        <Button onClick={() => choose("conversation")}>
          {one ? "Whole conversation" : "Whole conversations"}
        </Button>
        <Button variant="primary" autoFocus onClick={() => choose("newest")}>
          {one ? "Newest email only" : "Newest email of each"}
        </Button>
      </div>
    </Modal>
  );
}
