import { useEffect, useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useTimeFormat } from "@/hooks/useTimeFormat";
import { getSecureSetting, getSetting, setSecureSetting, setSetting } from "@/services/db/settings";
import { REMINDERS_DENIED } from "@/services/tasks/sync/apps/native";
import { OBSIDIAN_FOLDER_SETTING } from "@/services/tasks/sync/apps/obsidian";
import { TODOIST_TOKEN_SETTING } from "@/services/tasks/sync/apps/todoist";
import { TASK_APP_NAMES, setTaskAppEnabled, syncTasks } from "@/services/tasks/sync/taskSyncManager";
import { CONTAINER_NAME, type TaskAppId } from "@/services/tasks/sync/types";
import { useTaskSyncStore } from "@/stores/taskSyncStore";
import { reportError } from "@/stores/toastStore";
import { formatDateTime } from "@/utils/date";
import { IS_APP_STORE } from "@/constants/appStore";
import { Section } from "../SettingsSection";
import { ToggleRow } from "../ToggleRow";

const isMac = navigator.userAgent.includes("Macintosh");

const DESCRIPTIONS: Record<TaskAppId, string> = {
  reminders: `A list called ${CONTAINER_NAME}`,
  todoist: `A project called ${CONTAINER_NAME}`,
  things: `A project called ${CONTAINER_NAME}. Things gets the day of a task, not the time or priority`,
  obsidian: `A note called ${CONTAINER_NAME} tasks, in the format of the Tasks plugin`,
};

// The App Store sandbox allows neither scripting Things nor writing to a vault
const APP_IDS: TaskAppId[] = IS_APP_STORE
  ? ["reminders", "todoist"]
  : isMac
  ? ["reminders", "todoist", "things", "obsidian"]
  : ["todoist", "obsidian"];

/** Which todo apps tasks are kept in step with. */
export function TasksTab() {
  const enabled = useTaskSyncStore((s) => s.enabled);

  const toggle = (id: TaskAppId) => {
    setTaskAppEnabled(id, !enabled.includes(id)).catch((err) =>
      reportError(`Could not change syncing with ${TASK_APP_NAMES[id]}`, err));
  };

  return (
    <Section title="Sync tasks with">
      {APP_IDS.map((id) => (
        <div key={id} className="space-y-2">
          <ToggleRow
            label={TASK_APP_NAMES[id]}
            description={DESCRIPTIONS[id]}
            checked={enabled.includes(id)}
            onToggle={() => toggle(id)}
          />
          {enabled.includes(id) && (
            <div className="space-y-2 border-l-2 border-border-primary pl-3">
              {id === "todoist" && <TodoistToken />}
              {id === "obsidian" && <ObsidianFolder />}
              <SyncStatusLine id={id} />
            </div>
          )}
        </div>
      ))}
      <p className="text-xs text-text-tertiary">
        Changes go both ways. A task you delete here is deleted there. One you delete there is marked done here.
      </p>
    </Section>
  );
}

function SyncStatusLine({ id }: { id: TaskAppId }) {
  useTimeFormat();
  const status = useTaskSyncStore((s) => s.status[id]);
  let text: ReactNode = "Not synced yet";
  if (status?.state === "syncing") {
    text = <span className="inline-flex items-center gap-1.5"><Spinner size={12} /> Syncing…</span>;
  } else if (status?.state === "synced" && status.at) {
    text = `Synced ${formatDateTime(status.at)}`;
  } else if (status?.detail) {
    text = status.detail;
  }
  return (
    <div className="flex items-center justify-between gap-3" role="status">
      <span className={`text-xs ${status?.state === "failed" ? "text-danger" : "text-text-tertiary"}`}>{text}</span>
      <span className="flex shrink-0 gap-1">
        {status?.detail === REMINDERS_DENIED && (
          <Button
            size="xs"
            onClick={() => {
              openUrl("x-apple.systempreferences:com.apple.preference.security?Privacy_Reminders")
                .catch((err) => reportError("Could not open System Settings", err));
            }}
          >
            Open System Settings
          </Button>
        )}
        <Button size="xs" disabled={status?.state === "syncing"} onClick={() => void syncTasks([id], true)}>
          Sync now
        </Button>
      </span>
    </div>
  );
}

function TodoistToken() {
  const [token, setToken] = useState("");
  const [saved, setSaved] = useState("");

  useEffect(() => {
    getSecureSetting(TODOIST_TOKEN_SETTING)
      .then((value) => {
        setToken(value ?? "");
        setSaved(value ?? "");
      })
      .catch((err) => reportError("Could not read the Todoist token", err));
  }, []);

  const save = async () => {
    const value = token.trim();
    try {
      await setSecureSetting(TODOIST_TOKEN_SETTING, value);
      setSaved(value);
      await syncTasks(["todoist"], true);
    } catch (err) {
      reportError("Could not save the Todoist token", err);
    }
  };

  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <input
        type="password"
        value={token}
        onChange={(event) => setToken(event.target.value)}
        placeholder="API token"
        aria-label="Todoist API token"
        className="min-w-0 flex-1 bg-bg-tertiary text-text-primary text-sm px-3 py-1.5 rounded-md border border-border-primary focus:outline-none focus:border-accent"
      />
      <Button type="submit" disabled={token.trim() === saved}>Save</Button>
      <Button
        onClick={() => {
          openUrl("https://app.todoist.com/app/settings/integrations/developer")
            .catch((err) => reportError("Could not open Todoist", err));
        }}
      >
        Get token
      </Button>
    </form>
  );
}

function ObsidianFolder() {
  const [folder, setFolder] = useState<string | null>(null);

  useEffect(() => {
    getSetting(OBSIDIAN_FOLDER_SETTING)
      .then(setFolder)
      .catch((err) => reportError("Could not read the Obsidian folder", err));
  }, []);

  const choose = async () => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({ directory: true, multiple: false, title: "Choose a folder in your vault" });
      if (typeof picked !== "string") return;
      await setSetting(OBSIDIAN_FOLDER_SETTING, picked);
      setFolder(picked);
      await syncTasks(["obsidian"], true);
    } catch (err) {
      reportError("Could not set the Obsidian folder", err);
    }
  };

  return (
    <div className="flex items-center justify-between gap-3">
      <span className="min-w-0 truncate text-xs text-text-secondary">{folder ?? "No folder chosen"}</span>
      <Button size="xs" onClick={() => void choose()}>{folder ? "Change…" : "Choose folder…"}</Button>
    </div>
  );
}
