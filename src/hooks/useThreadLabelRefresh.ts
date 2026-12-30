import { useEffect } from "react";
import { getThreadLabelIds } from "@/services/db/threads";
import { findThread } from "@/stores/threadLookup";
import { useThreadStore } from "@/stores/threadStore";

/**
 * Labels can change in Gmail while the mail is open. The list reloads its own
 * rows after a sync, but the open mail may have come from somewhere else.
 */
export function useThreadLabelRefresh(accountId: string | null | undefined, threadId: string): void {
  useEffect(() => {
    if (!accountId) return;
    const refresh = async () => {
      try {
        const labelIds = await getThreadLabelIds(accountId, threadId);
        const { updateThread, ...state } = useThreadStore.getState();
        const open = findThread(state, threadId);
        if (open?.accountId !== accountId) return;
        if (labelIds.length === open.labelIds.length && labelIds.every((id) => open.labelIds.includes(id))) return;
        updateThread(threadId, { labelIds });
      } catch (err) {
        console.warn("Could not refresh the labels of the open email:", err);
      }
    };
    window.addEventListener("sndmail-sync-done", refresh);
    return () => window.removeEventListener("sndmail-sync-done", refresh);
  }, [accountId, threadId]);
}
