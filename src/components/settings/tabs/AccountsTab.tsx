import { useCallback, useEffect, useState } from "react";
import { ChevronRight, Mail, Plus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/TextField";
import { useUIStore } from "@/stores/uiStore";
import { useAccountStore } from "@/stores/accountStore";
import { reportError } from "@/stores/toastStore";
import { accountColor } from "@/constants/accountColors";
import { getSetting, getSecureSetting, setSecureSetting, setSetting } from "@/services/db/settings";
import { validateClientId, validateClientSecret } from "@/services/gmail/clientCredentials";
import { forceFullSync } from "@/services/gmail/syncManager";
import { refreshAfterAccountAdded } from "@/services/accounts/accountLifecycle";
import { AddAccount } from "@/components/accounts/AddAccount";
import { SetupClientId } from "@/components/accounts/SetupClientId";
import { Section } from "../SettingsSection";
import { SettingRow } from "../SettingRow";
import { SelectField } from "../SelectField";
import { IS_APP_STORE } from "@/constants/appStore";
import { BackgroundHelperSection } from "../BackgroundHelperSection";
import { CommonplaceSection } from "../CommonplaceSection";
import { PushStatus } from "../PushStatus";
import { AccountDetail, PROVIDER_LABELS } from "../AccountDetail";
import { SyncOfflineSection } from "../SyncOfflineSection";

/**
 * The account list, and — once a row is picked — that account's detail pane.
 * What is not about one mailbox sits below the list, folded where most people
 * never need it.
 */
export function AccountsTab() {
  const accounts = useAccountStore((s) => s.accounts);
  const addAccountPending = useUIStore((s) => s.settingsAddAccountPending);
  const clearAddAccountRequest = useUIStore((s) => s.clearAddAccountRequest);
  // Master–detail: the accounts list opens a per-account detail pane
  const [detailAccountId, setDetailAccountId] = useState<string | null>(null);
  const detailAccount = accounts.find((a) => a.id === detailAccountId) ?? null;
  const [showAddAccount, setShowAddAccount] = useState(false);
  const [showGoogleGuide, setShowGoogleGuide] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [apiSettingsSaved, setApiSettingsSaved] = useState(false);
  const [resyncing, setResyncing] = useState(false);
  const [syncPeriodDays, setSyncPeriodDays] = useState("365");
  const clientIdError = clientId.trim() ? validateClientId(clientId) : null;
  const clientSecretError = clientSecret.trim() ? validateClientSecret(clientSecret) : null;

  // Something outside settings (command palette, sidebar) asked to add an account
  useEffect(() => {
    if (!addAccountPending) return;
    setShowAddAccount(true);
    clearAddAccountRequest();
  }, [addAccountPending, clearAddAccountRequest]);

  const loadGoogleClient = useCallback(async () => {
    setClientId((await getSetting("google_client_id")) ?? "");
    setClientSecret((await getSecureSetting("google_client_secret")) ?? "");
  }, []);

  useEffect(() => {
    async function load() {
      await loadGoogleClient();
      setSyncPeriodDays((await getSetting("sync_period_days")) ?? "365");
    }
    load();
  }, [loadGoogleClient]);

  const handleSaveApiSettings = useCallback(async () => {
    const trimmedId = clientId.trim();
    const trimmedSecret = clientSecret.trim();
    // Never persist swapped credentials — Google only reports that as
    // `invalid_client` on its own page, after the browser is already open.
    if (trimmedId && validateClientId(trimmedId)) return;
    if (trimmedSecret && validateClientSecret(trimmedSecret)) return;
    if (trimmedId) {
      await setSetting("google_client_id", trimmedId);
    }
    if (trimmedSecret) {
      await setSecureSetting("google_client_secret", trimmedSecret);
    }
    setApiSettingsSaved(true);
    setTimeout(() => setApiSettingsSaved(false), 2000);
  }, [clientId, clientSecret]);

  const handleForceFullSync = useCallback(async () => {
    const activeIds = accounts.filter((a) => a.isActive).map((a) => a.id);
    if (activeIds.length === 0) return;
    setResyncing(true);
    try {
      await forceFullSync(activeIds);
    } catch (error) {
      reportError("Could not download mail again", error);
    } finally {
      setResyncing(false);
    }
  }, [accounts]);

  if (detailAccount) {
    return <AccountDetail account={detailAccount} onBack={() => setDetailAccountId(null)} />;
  }

  return (
    <>
      <Section
        title="Accounts"
        action={
          <Button
            variant="secondary"
            size="sm"
            icon={<Plus size={14} />}
            onClick={() => setShowAddAccount(true)}
          >
            Add account
          </Button>
        }
      >
        {accounts.length === 0 ? (
          <button
            onClick={() => setShowAddAccount(true)}
            className="w-full flex flex-col items-center gap-2 px-4 py-8 rounded-lg border border-dashed border-border-primary text-center hover:border-accent hover:bg-bg-hover transition-colors"
          >
            <Mail className="w-6 h-6 text-text-tertiary" />
            <span className="text-sm font-medium text-text-primary">
              Connect your first mailbox
            </span>
            <span className="text-xs text-text-tertiary">
              Sign in with Google, or set up any IMAP/SMTP provider
            </span>
          </button>
        ) : (
          <div className="space-y-2">
            {accounts.map((account, accountIndex) => {
              const providerLabel = PROVIDER_LABELS[account.provider ?? ""] ?? "Account";
              const current = accountColor(account.color, accountIndex);
              return (
                <button
                  key={account.id}
                  onClick={() => setDetailAccountId(account.id)}
                  className="w-full flex items-center gap-3 py-2.5 px-4 bg-bg-secondary rounded-lg text-left hover:bg-bg-hover transition-colors group"
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: current.hex }}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="text-sm font-medium text-text-primary flex items-center gap-2">
                      {account.displayName ?? account.email}
                      <span className="text-[0.6rem] font-medium px-1.5 py-0.5 rounded-full bg-bg-tertiary text-text-tertiary">
                        {providerLabel}
                      </span>
                    </span>
                    <span className="block text-xs text-text-tertiary truncate">
                      {account.email}
                    </span>
                    {account.provider !== "caldav" && (
                      <span className="block mt-1"><PushStatus accountId={account.id} /></span>
                    )}
                  </span>
                  <ChevronRight
                    size={15}
                    className="text-text-tertiary shrink-0 group-hover:text-text-secondary"
                  />
                </button>
              );
            })}
          </div>
        )}
        <p className="text-xs text-text-tertiary">
          New mail is pushed by the server the moment it arrives. Select an account for its signatures, aliases and folders.
        </p>
      </Section>

      {!IS_APP_STORE && <BackgroundHelperSection />}

      <Section title="Mail on this computer" folded>
        <SettingRow label="Keep mail from">
          <SelectField
            value={syncPeriodDays}
            options={[
              { value: "30", label: "Last 30 days" },
              { value: "90", label: "Last 90 days" },
              { value: "180", label: "Last 180 days" },
              { value: "365", label: "Last 1 year" },
            ]}
            onChange={async (val) => {
              setSyncPeriodDays(val);
              await setSetting("sync_period_days", val);
            }}
          />
        </SettingRow>
        <div className="flex items-center justify-between gap-4">
          <div>
            <span className="text-sm text-text-secondary">Download all mail again</span>
            <p className="text-xs text-text-tertiary mt-0.5">
              Needed after changing the period, or when mail is missing.
            </p>
          </div>
          <Button
            variant="secondary"
            size="md"
            icon={<RefreshCw size={14} className={resyncing ? "animate-spin" : ""} />}
            onClick={handleForceFullSync}
            disabled={resyncing || accounts.length === 0}
            className="bg-bg-tertiary text-text-primary border border-border-primary"
          >
            {resyncing ? "Downloading..." : "Download again"}
          </Button>
        </div>
      </Section>

      <SyncOfflineSection />

      <Section title="Google API" folded>
        <div className="space-y-3">
          <TextField
            label="Client ID"
            size="md"
            type="text"
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder="1234567890-abc.apps.googleusercontent.com"
            {...(clientIdError ? { error: clientIdError } : {})}
          />
          <TextField
            label="Client Secret"
            size="md"
            type="password"
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
            placeholder="GOCSPX-..."
            {...(clientSecretError ? { error: clientSecretError } : {})}
          />
          <div className="flex gap-2">
            <Button
              variant="primary"
              size="md"
              onClick={handleSaveApiSettings}
              disabled={!clientId.trim() || !!clientIdError || !!clientSecretError}
            >
              {apiSettingsSaved ? "Saved!" : "Save"}
            </Button>
            <Button variant="secondary" size="md" onClick={() => setShowGoogleGuide(true)}>
              Show setup guide
            </Button>
          </div>
          <p className="text-xs text-text-tertiary">
            With a new key, Gmail accounts you already added have to sign in again.
          </p>
        </div>
      </Section>

      {!IS_APP_STORE && <CommonplaceSection />}

      {showGoogleGuide && (
        <SetupClientId
          zIndex="z-[60]"
          onCancel={() => setShowGoogleGuide(false)}
          onComplete={() => {
            setShowGoogleGuide(false);
            void loadGoogleClient();
          }}
        />
      )}

      {showAddAccount && (
        <AddAccount
          zIndex="z-[60]"
          onClose={() => setShowAddAccount(false)}
          onSuccess={async () => {
            setShowAddAccount(false);
            await refreshAfterAccountAdded();
          }}
        />
      )}
    </>
  );
}
