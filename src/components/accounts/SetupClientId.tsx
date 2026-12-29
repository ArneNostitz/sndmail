import { useRef, useState, type ReactNode } from "react";
import { ExternalLink, FileUp } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { setSetting, setSecureSetting } from "@/services/db/settings";
import { parseClientFile, validateClientId, validateClientSecret } from "@/services/gmail/clientCredentials";
import { reportError } from "@/stores/toastStore";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";

const GOOGLE_AUTH_URL = "https://console.cloud.google.com/auth/overview";
const ENABLE_APIS_URL =
  "https://console.cloud.google.com/flows/enableapi?apiid=gmail.googleapis.com,calendar-json.googleapis.com";

interface SetupClientIdProps {
  onComplete: () => void;
  onCancel: () => void;
  /** Stacking context — raise it when opened from another overlay */
  zIndex?: string;
}

export function SetupClientId({ onComplete, onCancel, zIndex }: SetupClientIdProps) {
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [several, setSeveral] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  // Only complain once there is something to complain about
  const idError = clientId.trim() ? validateClientId(clientId) : null;
  const secretError = clientSecret.trim() ? validateClientSecret(clientSecret) : null;
  const canSave = !!clientId.trim() && !!clientSecret.trim() && !idError && !secretError;

  const handleSave = async () => {
    const trimmedId = clientId.trim();
    const trimmedSecret = clientSecret.trim();
    if (!canSave) return;

    setSaving(true);
    try {
      await setSetting("google_client_id", trimmedId);
      await setSecureSetting("google_client_secret", trimmedSecret);
      onComplete();
    } catch (err) {
      reportError("Could not save the Google access", err);
      setSaving(false);
    }
  };

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    const client = parseClientFile(await file.text());
    setFileError(client ? null : "This is not the file from Google. Its name starts with client_secret.");
    if (!client) return;
    setClientId(client.clientId);
    setClientSecret(client.clientSecret);
  };

  const open = (url: string) => {
    openUrl(url).catch((err) => reportError("Could not open Google in your browser", err));
  };

  return (
    <Modal
      isOpen={true}
      onClose={onCancel}
      title="Connect Gmail"
      width="w-full max-w-lg"
      zIndex={zIndex}
    >
      {/* The window can be 600px high, less than this guide needs */}
      <div className="p-4 max-h-[calc(100vh-8rem)] overflow-y-auto">
        <p className="text-text-secondary text-sm mb-4">
          sndmail has no server between you and Google, so you give it your own access
          key. It is free, takes about five minutes and is needed only once.
        </p>

        <fieldset className="flex gap-4 mb-4 text-sm text-text-primary">
          <legend className="text-text-secondary mb-1">How many Gmail accounts will you add?</legend>
          <label className="flex items-center gap-1.5">
            <input type="radio" name="accounts" checked={!several} onChange={() => setSeveral(false)} />
            One
          </label>
          <label className="flex items-center gap-1.5">
            <input type="radio" name="accounts" checked={several} onChange={() => setSeveral(true)} />
            Several
          </label>
        </fieldset>

        <ol className="text-text-secondary text-sm mb-4 space-y-4">
          <Step number={1} title="Create the key">
            <Button size="xs" className="border border-border-primary" icon={<ExternalLink size={12} />} onClick={() => open(GOOGLE_AUTH_URL)}>
              Open Google
            </Button>
            {several ? (
              <ul className="list-disc pl-4 space-y-0.5">
                <li>Create a project, press <b>Get started</b> and choose <b>External</b>.</li>
                <li>Under <b>Audience</b>, press <b>Publish app</b>. Otherwise Google signs you out every 7 days.</li>
                <li>Under <b>Clients</b>, press <b>Create client</b>, choose <b>Desktop app</b> and download the JSON file.</li>
              </ul>
            ) : (
              <ul className="list-disc pl-4 space-y-0.5">
                <li>Sign in with the Gmail account you want to add.</li>
                <li>Press <b>Get started</b> and choose <b>Personal</b>.</li>
                <li>Create a new project, choose <b>Desktop app</b> and press <b>Continue</b>.</li>
                <li>Press <b>Download JSON</b>.</li>
              </ul>
            )}
          </Step>
          <Step number={2} title="Allow mail and calendar">
            <Button size="xs" className="border border-border-primary" icon={<ExternalLink size={12} />} onClick={() => open(ENABLE_APIS_URL)}>
              Turn on Gmail and Calendar
            </Button>
            <p>Pick the project you just made, then confirm.</p>
          </Step>
          <Step number={3} title="Give sndmail the file">
            <Button size="xs" className="border border-border-primary" icon={<FileUp size={12} />} onClick={() => fileInput.current?.click()}>
              Choose downloaded file…
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept=".json,application/json"
              aria-label="File from Google"
              className="hidden"
              onChange={(e) => {
                void readFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            {fileError && <p role="alert" className="text-danger text-xs">{fileError}</p>}
            <p>Or copy the two values from Google:</p>
          </Step>
        </ol>

        <input
          type="text"
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          placeholder="Paste your Client ID here..."
          className={`w-full px-3 py-2 bg-bg-secondary border rounded-lg text-sm outline-none focus:border-accent ${
            idError ? "border-danger mb-1" : "border-border-primary mb-3"
          }`}
        />
        {idError && <p className="text-danger text-xs mb-3">{idError}</p>}

        <input
          type="password"
          value={clientSecret}
          onChange={(e) => setClientSecret(e.target.value)}
          placeholder="Paste your Client Secret here..."
          className={`w-full px-3 py-2 bg-bg-secondary border rounded-lg text-sm mb-1 outline-none focus:border-accent ${
            secretError ? "border-danger" : "border-border-primary"
          }`}
        />
        <p className={`text-xs mb-4 ${secretError ? "text-danger" : "text-text-tertiary"}`}>
          {secretError ?? (several
            ? "At sign-in Google warns that the app is not verified. Choose Advanced, then Go to your app."
            : "Both stay on this computer.")}
        </p>

        <div className="flex gap-3 justify-end">
          <button
            onClick={onCancel}
            className="px-4 py-2 text-sm text-text-secondary hover:text-text-primary transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={!canSave || saving}
            className="px-4 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {saving ? "Saving..." : "Save & Continue"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="shrink-0 w-5 h-5 rounded-full bg-accent-light text-accent text-xs font-semibold flex items-center justify-center">
        {number}
      </span>
      <div className="min-w-0 space-y-1.5">
        <div className="font-medium text-text-primary">{title}</div>
        {children}
      </div>
    </li>
  );
}
