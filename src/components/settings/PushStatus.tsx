import { Spinner } from "@/components/ui/Spinner";
import { useIdleStatusStore, describeIdleState, explainIdleFailure } from "@/stores/idleStatusStore";

const LOOK = {
  connected: { dot: "bg-success", text: "text-success" },
  failed: { dot: "bg-warning", text: "text-warning" },
  connecting: { dot: "bg-text-tertiary", text: "text-text-tertiary" },
  off: { dot: "bg-text-tertiary", text: "text-text-tertiary" },
} as const;

/** Whether the server is pushing new mail for one account, and why not. */
export function PushStatus({ accountId, explain = false }: { accountId: string; explain?: boolean }) {
  const state = useIdleStatusStore((s) => s.statuses[accountId]) ?? "off";
  const reason = useIdleStatusStore((s) => s.reasons[accountId]);
  return (
    <span className="block text-[0.6875rem]">
      <span className={`flex items-center gap-1.5 ${LOOK[state].text}`}>
        {state === "connecting"
          ? <Spinner size={11} label="Connecting" className="text-accent" />
          : <span aria-hidden="true" className={`inline-block w-2 h-2 rounded-full ${LOOK[state].dot}`} />}
        {describeIdleState(state)}
      </span>
      {explain && state === "failed" && (
        <span className="block mt-1 text-text-tertiary">{explainIdleFailure(reason)}</span>
      )}
    </span>
  );
}
