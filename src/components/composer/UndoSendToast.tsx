import { useEffect, useState } from "react";
import { useComposerStore, type PendingSend } from "@/stores/composerStore";

/** One row per message still inside its undo delay. */
export function UndoSendToast() {
  const pendingSends = useComposerStore((s) => s.pendingSends);
  if (pendingSends.length === 0) return null;

  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex flex-col gap-2">
      {pendingSends.map((send) => (
        <PendingSendRow key={send.id} send={send} />
      ))}
    </div>
  );
}

function PendingSendRow({ send }: { send: PendingSend }) {
  const [remainingMs, setRemainingMs] = useState(() => Math.max(0, send.deadline - Date.now()));

  useEffect(() => {
    const interval = window.setInterval(
      () => setRemainingMs(Math.max(0, send.deadline - Date.now())),
      100,
    );
    return () => window.clearInterval(interval);
  }, [send.deadline]);

  const progress = send.durationMs > 0 ? Math.min(100, (remainingMs / send.durationMs) * 100) : 0;

  return (
    <div role="status" className="toast-in bg-text-primary text-bg-primary rounded-lg shadow-lg overflow-hidden">
      <div className="px-4 py-2.5 flex items-center gap-3">
        <span className="text-sm tabular-nums whitespace-nowrap">
          Sending in {Math.ceil(remainingMs / 1000)}s
        </span>
        {send.subject && <span className="text-sm opacity-70 truncate max-w-[220px]">{send.subject}</span>}
        <button
          onClick={send.cancel}
          className="text-sm font-medium text-accent hover:text-accent-hover underline"
        >
          Cancel
        </button>
        <button
          onClick={send.skip}
          className="text-sm font-medium text-accent hover:text-accent-hover underline whitespace-nowrap"
        >
          Send now
        </button>
      </div>
      <div className="h-0.5 bg-white/20">
        <div
          className="h-full bg-accent rounded-full"
          style={{ width: `${progress}%`, transition: "width 100ms linear" }}
        />
      </div>
    </div>
  );
}
