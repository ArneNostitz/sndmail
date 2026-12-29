import { listen } from "@tauri-apps/api/event";
import { getSetting, setSetting } from "@/services/db/settings";
import { getIncompleteTaskCountForAccounts } from "@/services/db/tasks";
import { hasUnsyncedTasks } from "@/services/db/taskSync";
import { listedAccountIds, useAccountStore } from "@/stores/accountStore";
import { useTaskStore } from "@/stores/taskStore";
import { useTaskSyncStore } from "@/stores/taskSyncStore";
import { errorMessage, reportError } from "@/stores/toastStore";
import { TASKS_CHANGED_EVENT, notifyTasksChanged } from "../taskSource";
import { remindersApp, thingsApp } from "./apps/native";
import { obsidianApp } from "./apps/obsidian";
import { todoistApp } from "./apps/todoist";
import { syncTaskApp } from "./engine";
import { TaskSyncStale, TaskSyncWaiting, type TaskApp, type TaskAppId } from "./types";

/**
 * Decides when tasks are synced. There is no timer: a sync follows a change
 * here, a change Reminders announces, and coming back to the window, which is
 * when an edit made in one of the other apps can first be missed.
 */

const ENABLED_SETTING = "task_sync_apps";
const containerSetting = (app: TaskAppId) => `task_sync_container_${app}`;
const SETTLE_MS = 1_500;
const FOCUS_MS = 10_000;

const APPS: Record<TaskAppId, TaskApp> = {
  reminders: remindersApp,
  todoist: todoistApp,
  things: thingsApp,
  obsidian: obsidianApp,
};

export const TASK_APP_NAMES: Record<TaskAppId, string> = {
  reminders: "Apple Reminders",
  todoist: "Todoist",
  things: "Things",
  obsidian: "Obsidian",
};

/** One at a time: two syncs side by side would each add the same new task. */
let queue: Promise<void> = Promise.resolve();
let announcing = false;

async function announceChanges(): Promise<void> {
  const count = await getIncompleteTaskCountForAccounts(listedAccountIds(useAccountStore.getState()));
  useTaskStore.getState().setIncompleteCount(count);
  announcing = true;
  try {
    notifyTasksChanged();
  } finally {
    announcing = false;
  }
}

async function runSync(id: TaskAppId, interactive: boolean): Promise<void> {
  const { enabled, status, setStatus } = useTaskSyncStore.getState();
  if (!enabled.includes(id)) return;
  const before = status[id];
  setStatus(id, { state: "syncing" });
  try {
    const known = await getSetting(containerSetting(id));
    const sync = () => syncTaskApp(APPS[id], known, interactive);
    const result = await sync().catch((error) => {
      if (error instanceof TaskSyncStale) return sync();
      throw error;
    });
    if (result.container !== known) await setSetting(containerSetting(id), result.container);
    setStatus(id, { state: "synced", at: Date.now() });
    if (result.tasksChanged) await announceChanges();
  } catch (error) {
    const offline = !navigator.onLine && id === "todoist";
    if (offline || error instanceof TaskSyncWaiting) {
      setStatus(id, { state: "waiting", detail: offline ? "Waiting for a connection." : errorMessage(error) });
      return;
    }
    const detail = errorMessage(error);
    setStatus(id, { state: "failed", detail });
    // Said once, not on every return to the window
    if (before?.detail !== detail) reportError(`Could not sync tasks with ${TASK_APP_NAMES[id]}`, error);
  }
}

/** Sync the given apps now, or every one that is on. */
export function syncTasks(ids?: TaskAppId[], interactive = false): Promise<void> {
  queue = queue.then(async () => {
    for (const id of ids ?? useTaskSyncStore.getState().enabled) await runSync(id, interactive);
  }).catch((error) => {
    reportError("Could not sync tasks", error);
  });
  return queue;
}

/** Turn an app on or off. Its copies stay, so turning it back on resumes. */
export async function setTaskAppEnabled(id: TaskAppId, on: boolean): Promise<void> {
  const rest = useTaskSyncStore.getState().enabled.filter((app) => app !== id);
  const enabled = on ? [...rest, id] : rest;
  await setSetting(ENABLED_SETTING, JSON.stringify(enabled));
  useTaskSyncStore.getState().setEnabled(enabled);
  if (on) await syncTasks([id], true);
}

function parseEnabled(value: string | null): TaskAppId[] {
  try {
    const parsed: unknown = JSON.parse(value ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is TaskAppId => id in APPS) : [];
  } catch {
    return [];
  }
}

/** Start following changes. Returns the function that stops it. */
export async function startTaskSync(): Promise<() => void> {
  useTaskSyncStore.getState().setEnabled(parseEnabled(await getSetting(ENABLED_SETTING)));

  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = new Set<TaskAppId>();
  const schedule = (ids: TaskAppId[] = useTaskSyncStore.getState().enabled) => {
    if (ids.length === 0) return;
    for (const id of ids) due.add(id);
    clearTimeout(timer);
    timer = setTimeout(() => {
      const ids = [...due];
      due = new Set();
      void syncTasks(ids);
    }, SETTLE_MS);
  };

  const onTasksChanged = () => {
    // The sync's own changes still have to reach the other apps that are on
    if (!announcing || useTaskSyncStore.getState().enabled.length > 1) schedule();
  };
  let lastFocus = 0;
  const onFocus = () => {
    if (Date.now() - lastFocus < FOCUS_MS) return;
    lastFocus = Date.now();
    schedule();
  };
  const onOnline = () => schedule();
  // A mail rule can add a task while nobody is looking at the window
  const onMailSynced = () => {
    void (async () => {
      const ids: TaskAppId[] = [];
      for (const id of useTaskSyncStore.getState().enabled) {
        if (await hasUnsyncedTasks(id)) ids.push(id);
      }
      schedule(ids);
    })().catch((error) => console.warn("Could not check for unsynced tasks:", error));
  };

  window.addEventListener(TASKS_CHANGED_EVENT, onTasksChanged);
  window.addEventListener("focus", onFocus);
  window.addEventListener("online", onOnline);
  window.addEventListener("sndmail-sync-done", onMailSynced);
  const unlisten = await listen("sndmail-reminders-changed", () => {
    if (useTaskSyncStore.getState().enabled.includes("reminders")) schedule(["reminders"]);
  });
  schedule();

  return () => {
    clearTimeout(timer);
    window.removeEventListener(TASKS_CHANGED_EVENT, onTasksChanged);
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("sndmail-sync-done", onMailSynced);
    unlisten();
  };
}
