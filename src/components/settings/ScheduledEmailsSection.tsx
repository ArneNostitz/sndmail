import { useCallback, useEffect, useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { Tooltip } from "@/components/ui/Tooltip";
import { useTimeFormat } from "@/hooks/useTimeFormat";
import { restoreMessage } from "@/services/composer/pendingSend";
import {
  deleteScheduledEmail,
  getScheduledEmail,
  listScheduledEmails,
  type ScheduledEmailSummary,
} from "@/services/db/scheduledEmails";
import { notify, reportError } from "@/stores/toastStore";
import { useUIStore } from "@/stores/uiStore";
import { formatDateTime } from "@/utils/date";
import { scheduledEmailToDraft } from "@/utils/scheduledDraft";
import { Section } from "./SettingsSection";

/** Mail waiting for its send time, and mail that could not be sent. */
export function ScheduledEmailsSection() {
  useTimeFormat();
  const [emails, setEmails] = useState<ScheduledEmailSummary[]>([]);

  const load = useCallback(async () => {
    try {
      setEmails(await listScheduledEmails());
    } catch (err) {
      reportError("Could not load scheduled emails", err);
    }
  }, []);

  useEffect(() => {
    void load();
    window.addEventListener("sndmail-scheduled-changed", load);
    return () => window.removeEventListener("sndmail-scheduled-changed", load);
  }, [load]);

  /** Take it off the schedule. False when it went out before we got there. */
  const remove = async (id: string): Promise<boolean> => {
    const removed = await deleteScheduledEmail(id);
    if (!removed) notify("warning", "Too late to change", "This email is already being sent.");
    await load();
    return removed;
  };

  const handleEdit = async (id: string) => {
    try {
      const email = await getScheduledEmail(id);
      if (!email) return await load();
      // Built first, so an unreadable row is not deleted
      const draft = scheduledEmailToDraft(email);
      if (!(await remove(id))) return;
      useUIStore.getState().closeSettings();
      restoreMessage(draft);
    } catch (err) {
      reportError("Could not open the scheduled email", err);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await remove(id);
    } catch (err) {
      reportError("Could not delete the scheduled email", err);
    }
  };

  return (
    <Section title="Scheduled emails">
      {emails.length === 0 && <p className="text-sm text-text-tertiary">Nothing scheduled</p>}
      {emails.map((email) => {
        const subject = email.subject || "(no subject)";
        return (
          <div
            key={email.id}
            className="flex items-center justify-between py-2 px-3 bg-bg-secondary rounded-md"
          >
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium text-text-primary truncate">{subject}</div>
              <div className="text-xs text-text-tertiary truncate">
                {formatDateTime(email.scheduled_at * 1000)} to {email.to_addresses}
              </div>
              {email.status === "failed" && (
                <div className="text-xs text-danger break-words">
                  Not sent: {email.error_message ?? "unknown error"}
                </div>
              )}
            </div>
            <div className="flex items-center gap-1">
              <Tooltip content="Edit">
                <button
                  onClick={() => void handleEdit(email.id)}
                  aria-label={`Edit ${subject}`}
                  className="p-1 text-text-tertiary hover:text-text-primary"
                >
                  <Pencil size={13} />
                </button>
              </Tooltip>
              <Tooltip content="Delete">
                <button
                  onClick={() => void handleDelete(email.id)}
                  aria-label={`Delete ${subject}`}
                  className="p-1 text-text-tertiary hover:text-danger"
                >
                  <Trash2 size={13} />
                </button>
              </Tooltip>
            </div>
          </div>
        );
      })}
    </Section>
  );
}
