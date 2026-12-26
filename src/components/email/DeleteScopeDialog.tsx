import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import {
  useDeleteScopeStore, type DeletePersonQuestion, type DeleteScope, type DeleteScopeQuestion,
} from "@/stores/deleteScopeStore";

/**
 * Asks what a normal delete should take, until the answer is remembered, and
 * whether deleting a person with ⌥ held takes the user's replies too.
 */
export function DeleteScopeDialog() {
  const question = useDeleteScopeStore((s) => s.question);
  const person = useDeleteScopeStore((s) => s.personQuestion);
  if (person) return <PersonQuestion question={person} />;
  return question ? <Question question={question} /> : null;
}

/**
 * The dialog has the keyboard: a mail shortcut must not reach the list behind
 * it. Tab, Enter and Space are the browser's own and still work.
 */
function useDialogKeys(cancel: () => void) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        cancel();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [cancel]);
}

const emails = (n: number) => `${n} email${n === 1 ? "" : "s"}`;
const replies = (n: number) => `${n} email${n === 1 ? "" : "s"} you sent them`;

function PersonQuestion({ question: { person, folder, theirs, replies: mine } }: { question: DeletePersonQuestion }) {
  const answer = useDeleteScopeStore((s) => s.answerPerson);
  const cancel = useCallback(() => answer(null), [answer]);
  useDialogKeys(cancel);

  return (
    <Modal isOpen onClose={cancel} title="Delete your replies too?" width="w-full max-w-md mx-4" zIndex="z-[200]">
      <div className="px-4 py-3 space-y-3 text-sm text-text-secondary">
        <p>The conversations in {folder} hold {emails(theirs)} from {person} and {replies(mine)}.</p>
        <p className="text-xs text-text-tertiary">
          Only emails in these conversations go to Trash. Your replies would also leave Sent. Other folders and emails from other people stay.
        </p>
      </div>
      <div className="px-4 py-3 border-t border-border-primary flex justify-end gap-2">
        <Button onClick={cancel}>Cancel</Button>
        <Button variant="danger" autoFocus={theirs === 0} onClick={() => answer("withReplies")}>Delete all with replies</Button>
        {theirs > 0 && (
          <Button variant="primary" autoFocus onClick={() => answer("theirs")}>Keep my replies</Button>
        )}
      </div>
    </Modal>
  );
}

function Question({ question }: { question: DeleteScopeQuestion }) {
  const answer = useDeleteScopeStore((s) => s.answer);
  const [remember, setRemember] = useState(false);
  const one = question.conversations === 1;

  const cancel = useCallback(() => answer(null), [answer]);
  useDialogKeys(cancel);

  const choose = (scope: DeleteScope) => answer({ scope, remember });

  return (
    <Modal isOpen onClose={cancel} title="What should Delete take?" width="w-full max-w-md mx-4" zIndex="z-[200]">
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
