import { useCallback, useEffect, useState, type KeyboardEvent } from "react";
import { Modal } from "@/components/ui/Modal";
import { notify } from "@/stores/toastStore";
import { FilterForm } from "./FilterForm";

interface RuleTarget {
  accountId: string;
  address: string;
}

/**
 * A new mail rule for one sender. Opens on `sndmail-make-rule` (the email
 * menus) and saves into the mailbox the email is in, whichever is active.
 */
export function MakeRuleDialog() {
  const [target, setTarget] = useState<RuleTarget | null>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    const onMakeRule = (e: Event) => {
      setTarget((e as CustomEvent<RuleTarget>).detail);
      setOpen(true);
    };
    window.addEventListener("sndmail-make-rule", onMakeRule);
    return () => window.removeEventListener("sndmail-make-rule", onMakeRule);
  }, []);

  // Mail shortcuts must not reach the list behind: `e` on a button here would archive
  const handleKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Escape") close();
  };

  const handleSaved = () => {
    close();
    notify("success", `Rule saved for ${target?.address}`, "It applies to new emails. Change it under Settings, Mail Rules.");
  };

  return (
    <Modal isOpen={open} onClose={close} title="Make rule" width="w-96" panelClassName="max-h-[calc(100vh-1rem)] overflow-y-auto" aside>
      {target && (
        // Focusable, so a click between the fields keeps the keyboard in here
        <div
          ref={(el) => { if (el && !el.contains(document.activeElement)) el.focus(); }}
          tabIndex={-1}
          onKeyDown={handleKeyDown}
          className="space-y-3 p-4 outline-none"
        >
          <p className="text-xs text-text-tertiary">Choose what happens to new emails from {target.address}.</p>
          <FilterForm
            accountId={target.accountId}
            name={target.address}
            criteria={{ from: target.address }}
            onSaved={handleSaved}
            onCancel={close}
          />
        </div>
      )}
    </Modal>
  );
}
