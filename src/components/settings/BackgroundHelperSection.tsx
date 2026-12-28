import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useComposerStore } from "@/stores/composerStore";
import { reportError } from "@/stores/toastStore";
import { getSetting, setSetting } from "@/services/db/settings";
import { getDb } from "@/services/db/connection";
import { Section } from "./SettingsSection";
import { ToggleRow } from "./ToggleRow";

/** The helper that receives mail while the window is closed. */
export function BackgroundHelperSection() {
  const [backgroundWorkerEnabled, setBackgroundWorkerEnabled] = useState(true);
  const [backgroundWorkerReady, setBackgroundWorkerReady] = useState(false);
  const [workerNotificationPermission, setWorkerNotificationPermission] = useState<string | null>(null);

  useEffect(() => {
    async function load() {
      setBackgroundWorkerEnabled((await getSetting("background_worker_enabled")) !== "false");
      setBackgroundWorkerReady(await invoke<boolean>("worker_is_ready").catch(() => false));
      try {
        const db = await getDb();
        const [status] = await db.select<{ phase: string; permission: string; error: string | null }[]>(
          "SELECT phase, permission, error FROM worker_notification_status WHERE id = 1",
        );
        setWorkerNotificationPermission(status
          ? status.permission === "denied"
            ? "denied"
            : status.error ?? status.permission
          : null);
      } catch {
        setWorkerNotificationPermission(null);
      }
    }
    load();
  }, []);

  const handleBackgroundWorkerToggle = useCallback(async () => {
    try {
      if (useComposerStore.getState().isOpen) {
        throw new Error("Close the composer after its draft has saved, then change background mail.");
      }
      if (backgroundWorkerEnabled) {
        await invoke("worker_disable");
        for (let attempt = 0; attempt < 20; attempt++) {
          if (!(await invoke<boolean>("worker_is_running"))) break;
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        if (await invoke<boolean>("worker_is_running")) {
          throw new Error("The helper is still shutting down. Try again in a moment.");
        }
        await setSetting("background_worker_enabled", "false");
      } else {
        // Reload first so the frontend releases its own watchers before the
        // helper is registered by App startup.
        await setSetting("background_worker_enabled", "true");
      }
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (error) {
      reportError("Could not change background mail", error);
    }
  }, [backgroundWorkerEnabled]);

  return (
    <Section title="Background">
      <ToggleRow
        label="Background mail helper"
        description="Receive mail and login codes while the sndmail window is closed. Changing this restarts sndmail."
        checked={backgroundWorkerEnabled}
        onToggle={handleBackgroundWorkerToggle}
      />
      <p className="text-xs text-text-tertiary">
        {backgroundWorkerEnabled
          ? backgroundWorkerReady ? "Helper connected" : "Helper starting or needs attention"
          : "Background mail is off"}
      </p>
      {backgroundWorkerEnabled && workerNotificationPermission === "denied" && (
        <p className="text-xs text-warning">
          Background notifications are blocked. Open System Settings → Notifications → SndmailWorker and enable Allow Notifications.
        </p>
      )}
      {backgroundWorkerEnabled && workerNotificationPermission && workerNotificationPermission !== "denied" && (
        <p className="text-xs text-text-tertiary">
          Background notification status: {workerNotificationPermission.replaceAll("_", " ")}.
        </p>
      )}
    </Section>
  );
}
