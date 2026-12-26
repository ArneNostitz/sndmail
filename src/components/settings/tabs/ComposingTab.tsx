import { useCallback, useEffect, useState } from "react";
import { DELETE_SCOPE_SETTING, type DeleteScope } from "@/stores/deleteScopeStore";
import { useUIStore } from "@/stores/uiStore";
import { getSetting, setSetting } from "@/services/db/settings";
import { Section } from "../SettingsSection";
import { SettingRow } from "../SettingRow";
import { SelectField } from "../SelectField";
import { ToggleRow } from "../ToggleRow";
import { ScheduledEmailsSection } from "../ScheduledEmailsSection";
import { TemplateEditor } from "../TemplateEditor";

/** Sending, read receipts, reply behaviour and templates. */
export function ComposingTab() {
  const sendAndArchive = useUIStore((s) => s.sendAndArchive);
  const setSendAndArchive = useUIStore((s) => s.setSendAndArchive);
  const defaultReplyMode = useUIStore((s) => s.defaultReplyMode);
  const setDefaultReplyMode = useUIStore((s) => s.setDefaultReplyMode);
  const markAsReadBehavior = useUIStore((s) => s.markAsReadBehavior);
  const setMarkAsReadBehavior = useUIStore((s) => s.setMarkAsReadBehavior);

  const setSettingsTab = useUIStore((s) => s.setSettingsTab);

  const [undoSendDelay, setUndoSendDelay] = useState("5");
  const [requestReadReceipts, setRequestReadReceipts] = useState(false);
  const [readReceiptResponse, setReadReceiptResponse] = useState<"ask" | "always" | "never">("ask");

  const [deleteScope, setDeleteScope] = useState<DeleteScope | "ask">("ask");

  useEffect(() => {
    async function load() {
      setUndoSendDelay((await getSetting("undo_send_delay_seconds")) ?? "5");
      setRequestReadReceipts((await getSetting("read_receipt_request_default")) === "true");
      const receiptResponse = await getSetting("read_receipt_response");
      if (receiptResponse === "always" || receiptResponse === "never") {
        setReadReceiptResponse(receiptResponse);
      }
      const scope = await getSetting(DELETE_SCOPE_SETTING);
      if (scope === "newest" || scope === "conversation") setDeleteScope(scope);
    }
    load();
  }, []);

  const handleUndoDelayChange = useCallback(async (value: string) => {
    setUndoSendDelay(value);
    await setSetting("undo_send_delay_seconds", value);
  }, []);

  const handleRequestReadReceiptsToggle = useCallback(async () => {
    const newVal = !requestReadReceipts;
    setRequestReadReceipts(newVal);
    await setSetting("read_receipt_request_default", newVal ? "true" : "false");
  }, [requestReadReceipts]);

  const handleReadReceiptResponseChange = useCallback(async (value: "ask" | "always" | "never") => {
    setReadReceiptResponse(value);
    await setSetting("read_receipt_response", value);
  }, []);

  const handleDeleteScopeChange = useCallback(async (value: DeleteScope | "ask") => {
    setDeleteScope(value);
    await setSetting(DELETE_SCOPE_SETTING, value);
  }, []);

  return (
    <>
      <Section title="Sending">
        <SettingRow label="Undo send delay">
          <SelectField
            value={undoSendDelay}
            options={[
              { value: "5", label: "5 seconds" },
              { value: "10", label: "10 seconds" },
              { value: "30", label: "30 seconds" },
            ]}
            onChange={handleUndoDelayChange}
          />
        </SettingRow>
        <ToggleRow
          label="Send and archive"
          description="Automatically archive threads after sending a reply"
          checked={sendAndArchive}
          onToggle={() => setSendAndArchive(!sendAndArchive)}
        />
        <p className="text-xs text-text-tertiary">
          Signatures belong to an account.{" "}
          <button
            onClick={() => setSettingsTab("accounts")}
            className="text-accent hover:text-accent-hover transition-colors"
          >
            Open Accounts
          </button>
        </p>
      </Section>

      <ScheduledEmailsSection />

      <Section title="Read receipts">
        <ToggleRow
          label="Request read receipts"
          description="Ask recipients to confirm when they open your emails. Their mail client decides whether to answer."
          checked={requestReadReceipts}
          onToggle={handleRequestReadReceiptsToggle}
        />
        <SettingRow label="When a receipt is requested">
          <SelectField
            value={readReceiptResponse}
            options={[
              { value: "ask", label: "Ask me" },
              { value: "always", label: "Always send" },
              { value: "never", label: "Never send" },
            ]}
            onChange={handleReadReceiptResponseChange}
          />
        </SettingRow>
      </Section>

      <Section title="Behavior">
        <SettingRow label="Default reply action">
          <SelectField
            value={defaultReplyMode}
            options={[
              { value: "reply", label: "Reply" },
              { value: "replyAll", label: "Reply All" },
            ]}
            onChange={setDefaultReplyMode}
          />
        </SettingRow>
        <SettingRow label="Mark as read">
          <SelectField
            value={markAsReadBehavior}
            options={[
              { value: "instant", label: "Instantly" },
              { value: "2s", label: "After 2 seconds" },
              { value: "manual", label: "Manually" },
            ]}
            onChange={setMarkAsReadBehavior}
          />
        </SettingRow>
        <SettingRow label="Delete takes">
          <SelectField
            value={deleteScope}
            options={[
              { value: "ask", label: "Ask me" },
              { value: "newest", label: "Newest email only" },
              { value: "conversation", label: "Whole conversation" },
            ]}
            onChange={handleDeleteScopeChange}
          />
        </SettingRow>
      </Section>

      <Section title="Templates" folded>
        <TemplateEditor />
      </Section>
    </>
  );
}
