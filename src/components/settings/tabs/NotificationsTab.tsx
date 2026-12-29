import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { mailAccounts, useAccountStore } from "@/stores/accountStore";
import {
  applyNotificationsEnabled,
  getNotificationBackend,
  type NotificationBackend,
} from "@/services/notifications/notificationManager";
import { getSetting, setSetting } from "@/services/db/settings";
import { ChipGroup } from "../ChipGroup";
import { Section } from "../SettingsSection";
import { ToggleRow } from "../ToggleRow";
import { NotificationButtonsRow } from "../NotificationButtonsRow";

const CATEGORIES = ["Primary", "Updates", "Promotions", "Social", "Newsletters"] as const;

/** Which mail announces itself, and how. */
export function NotificationsTab() {
  const accounts = useAccountStore((s) => s.accounts);
  const mailboxes = mailAccounts(accounts);

  const [notificationsEnabled, setNotificationsEnabled] = useState(true);
  const [notificationBackend, setNotificationBackend] = useState<NotificationBackend>("off");
  const [otpDetection, setOtpDetection] = useState(true);
  // null: never chosen, which means every mailbox
  const [notifyAccounts, setNotifyAccounts] = useState<Set<string> | null>(null);
  const [smartNotifications, setSmartNotifications] = useState(true);
  const [notifyCategories, setNotifyCategories] = useState<Set<string>>(() => new Set(["Primary"]));
  const [vipSenders, setVipSenders] = useState<{ email_address: string; display_name: string | null }[]>([]);
  const [newVipEmail, setNewVipEmail] = useState("");

  useEffect(() => {
    async function load() {
      setNotificationsEnabled((await getSetting("notifications_enabled")) !== "false");
      setNotificationBackend(getNotificationBackend());
      setOtpDetection((await getSetting("otp_detection")) !== "false");
      const accountsSetting = await getSetting("notify_accounts");
      setNotifyAccounts(accountsSetting === null ? null : new Set(accountsSetting.split(",").filter(Boolean)));
      setSmartNotifications((await getSetting("smart_notifications")) !== "false");
      const notifCats = await getSetting("notify_categories");
      if (notifCats) {
        setNotifyCategories(new Set(notifCats.split(",").map((s) => s.trim()).filter(Boolean)));
      }
      try {
        const { getAllVipSenders } = await import("@/services/db/notificationVips");
        const current = useAccountStore.getState().accounts;
        const activeId = current.find((a) => a.isActive)?.id;
        if (activeId) {
          const vips = await getAllVipSenders(activeId);
          setVipSenders(vips.map((v) => ({ email_address: v.email_address, display_name: v.display_name })));
        }
      } catch {
        // VIP table may not exist yet
      }
    }
    load();
  }, []);

  const handleNotificationsToggle = useCallback(async () => {
    const newVal = !notificationsEnabled;
    setNotificationsEnabled(newVal);
    await setSetting("notifications_enabled", newVal ? "true" : "false");
    // Takes effect now, not at the next start; switching on may show the
    // system permission prompt
    await applyNotificationsEnabled(newVal);
    setNotificationBackend(getNotificationBackend());
  }, [notificationsEnabled]);

  const addVip = useCallback(async () => {
    const email = newVipEmail.trim();
    if (!email) return;
    const activeId = accounts.find((a) => a.isActive)?.id;
    if (!activeId) return;
    const { addVipSender } = await import("@/services/db/notificationVips");
    await addVipSender(activeId, email);
    setVipSenders((prev) => [...prev, { email_address: email.toLowerCase(), display_name: null }]);
    setNewVipEmail("");
  }, [accounts, newVipEmail]);

  return (
    <>
      <Section title="Notifications">
        <ToggleRow
          label="Enable notifications"
          checked={notificationsEnabled}
          onToggle={handleNotificationsToggle}
        />
        <ToggleRow
          label="Detect login codes"
          description="Announce codes and sign-in links from every mailbox and copy the code"
          checked={otpDetection}
          onToggle={async () => {
            const next = !otpDetection;
            setOtpDetection(next);
            await setSetting("otp_detection", next ? "true" : "false");
          }}
        />
        {notificationsEnabled && (
          <NotificationButtonsRow backend={notificationBackend} onBackendChange={setNotificationBackend} />
        )}
      </Section>

      <Section title="Which mail">
        <ChipGroup
          label="Mailboxes"
          options={mailboxes.map(({ id, email }) => ({ value: id, label: email }))}
          selected={notifyAccounts ?? new Set(mailboxes.map(({ id }) => id))}
          onChange={async (next) => {
            setNotifyAccounts(next);
            await setSetting("notify_accounts", [...next].join(","));
          }}
        />
        <ToggleRow
          label="Only important mail"
          description="Notify for the categories and senders you pick, not for everything"
          checked={smartNotifications}
          onToggle={async () => {
            const newVal = !smartNotifications;
            setSmartNotifications(newVal);
            await setSetting("smart_notifications", newVal ? "true" : "false");
          }}
        />
        {smartNotifications && (
          <ChipGroup
            label="Categories"
            options={CATEGORIES.map((cat) => ({ value: cat, label: cat }))}
            selected={notifyCategories}
            onChange={async (next) => {
              setNotifyCategories(next);
              await setSetting("notify_categories", [...next].join(","));
            }}
          />
        )}
        <p className="text-xs text-text-tertiary">
          A mail rule with the Notify me action always notifies.
        </p>
      </Section>

      {smartNotifications && (
      <Section title="VIP Senders">
        <p className="text-xs text-text-tertiary mb-2">
          These senders always notify, whatever their category.
        </p>
        <div className="space-y-1.5">
          {vipSenders.map((vip) => (
            <div key={vip.email_address} className="flex items-center justify-between py-1.5 px-3 bg-bg-secondary rounded-md">
              <span className="text-xs text-text-primary truncate">
                {vip.display_name ? `${vip.display_name} (${vip.email_address})` : vip.email_address}
              </span>
              <button
                onClick={async () => {
                  const activeId = accounts.find((a) => a.isActive)?.id;
                  if (!activeId) return;
                  const { removeVipSender } = await import("@/services/db/notificationVips");
                  await removeVipSender(activeId, vip.email_address);
                  setVipSenders((prev) => prev.filter((v) => v.email_address !== vip.email_address));
                }}
                className="text-xs text-danger hover:text-danger/80 ml-2 shrink-0"
              >
                Remove
              </button>
            </div>
          ))}
        </div>
        <div className="flex gap-2 mt-2">
          <input
            type="email"
            value={newVipEmail}
            onChange={(e) => setNewVipEmail(e.target.value)}
            placeholder="email@example.com"
            aria-label="Add VIP sender"
            className="flex-1 px-3 py-1.5 bg-bg-tertiary border border-border-primary rounded-md text-xs text-text-primary outline-none focus:border-accent"
            onKeyDown={(e) => {
              if (e.key === "Enter") addVip();
            }}
          />
          <Button variant="primary" onClick={addVip} disabled={!newVipEmail.trim()}>
            Add
          </Button>
        </div>
      </Section>
      )}
    </>
  );
}
