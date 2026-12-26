import { create } from "zustand";

/**
 * Whether an account's push connection is up. Nothing else brings new mail,
 * so a "failed" one has to be visible.
 *
 * "off"        — nothing watches the account (yet)
 * "connecting" — being dialled, or dropped and about to be dialled again
 * "connected"  — the server is holding our IDLE connection open
 * "failed"     — refused, or unreachable several times in a row
 *
 * Driven by what the watcher reports: the background helper through
 * `worker_push_status`, or the in-app watcher through its events.
 */
export type IdleState = "off" | "connecting" | "connected" | "failed";

interface IdleStatusStore {
  statuses: Record<string, IdleState>;
  /** The reason behind a "failed", for the tooltip to explain. */
  reasons: Record<string, string>;
  setStatus: (accountId: string, state: IdleState, reason?: string) => void;
  clearAll: () => void;
}

export const useIdleStatusStore = create<IdleStatusStore>((set) => ({
  statuses: {},
  reasons: {},
  setStatus: (accountId, state, reason) =>
    set((s) => {
      const reasons = { ...s.reasons };
      if (reason) reasons[accountId] = reason;
      else delete reasons[accountId];
      return { statuses: { ...s.statuses, [accountId]: state }, reasons };
    }),
  clearAll: () => set({ statuses: {}, reasons: {} }),
}));

/** Plain words for a state, shared by every place that shows it. */
export function describeIdleState(state: IdleState | undefined): string {
  switch (state) {
    case "connected":
      return "New mail arrives instantly";
    case "connecting":
      return "Connecting…";
    case "failed":
      return "Not receiving new mail";
    default:
      return "Not connected";
  }
}

/**
 * Turn a server's refusal into something a person can act on. The raw error
 * is kept in the store for the tooltip; this is the one-line version.
 */
export function explainIdleFailure(reason: string | undefined): string {
  if (!reason) return "The server refused the connection.";
  if (/credential unavailable/i.test(reason)) {
    return "sndmail could not unlock the stored login for this account.";
  }
  if (/AUTHENTICATIONFAILED|invalid credentials|auth/i.test(reason)) {
    return "The server refused the login. A Gmail account needs to be re-authorized, any other account needs its password checked.";
  }
  if (/not support IMAP IDLE/i.test(reason)) {
    return "This server cannot push new mail. Use refresh to fetch it.";
  }
  if (/network unavailable|provider unavailable/i.test(reason)) {
    return "The mail server cannot be reached. sndmail keeps trying.";
  }
  if (/timed out|timeout/i.test(reason)) {
    return "The server did not answer in time.";
  }
  if (/IMAP.*disabled|not enabled/i.test(reason)) {
    return "IMAP is switched off for this account in the provider's settings.";
  }
  return reason;
}
