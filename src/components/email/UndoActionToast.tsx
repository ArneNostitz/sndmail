import { Undo2 } from "lucide-react";
import { undoLast } from "@/services/undo";
import { useUndoStore } from "@/stores/undoStore";

/**
 * Offers to take back the newest archive, move or delete. Undoing it brings up
 * the one before, as long as that is still open. Sits above the undo-send toast,
 * which can be up at the same time.
 */
export function UndoActionToast() {
  const offer = useUndoStore((s) => s.offers[s.offers.length - 1]);
  if (!offer) return null;

  return (
    <div
      role="status"
      className="fixed bottom-16 left-1/2 z-50 flex max-w-[90vw] -translate-x-1/2 items-center gap-3 rounded-lg bg-text-primary px-4 py-2.5 text-bg-primary shadow-lg"
    >
      <span className="truncate text-sm">{offer.text}</span>
      <button
        onClick={() => void undoLast(offer.id)}
        className="flex shrink-0 items-center gap-1.5 text-sm font-semibold hover:underline"
      >
        <Undo2 size={14} />
        Undo
      </button>
    </div>
  );
}
