import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const settings: Record<string, string> = {};
vi.mock("@/services/db/settings", () => ({
  getSetting: vi.fn(async (key: string) => settings[key] ?? null),
  setSetting: vi.fn(async (key: string, value: string) => { settings[key] = value; }),
  getSecureSetting: vi.fn(async (key: string) => settings[key] ?? null),
  setSecureSetting: vi.fn(async (key: string, value: string) => { settings[key] = value; }),
}));
const syncTaskApp = vi.hoisted(() => vi.fn());
vi.mock("@/services/tasks/sync/engine", () => ({ syncTaskApp }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

import { useTaskSyncStore } from "@/stores/taskSyncStore";
import { TaskSyncWaiting } from "@/services/tasks/sync/types";
import { TasksTab } from "./TasksTab";

describe("TasksTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(settings)) delete settings[key];
    useTaskSyncStore.setState({ enabled: [], status: {} });
    syncTaskApp.mockResolvedValue({ container: "c", tasksChanged: false });
  });

  it("turns an app on, asks what it needs, and remembers", async () => {
    syncTaskApp.mockRejectedValueOnce(new TaskSyncWaiting("Add your API token."));
    render(<TasksTab />);
    fireEvent.click(screen.getByRole("switch", { name: "Todoist" }));
    expect(await screen.findByText("Add your API token.")).toBeInTheDocument();
    expect(settings.task_sync_apps).toBe('["todoist"]');

    fireEvent.change(screen.getByLabelText("Todoist API token"), { target: { value: " abc " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/^Synced /)).toBeInTheDocument();
    expect(settings.task_sync_todoist_token).toBe("abc");
    expect(settings.task_sync_container_todoist).toBe("c");
  });

  it("shows why a sync failed and stops when turned off", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    syncTaskApp.mockRejectedValue(new Error("No such folder"));
    useTaskSyncStore.setState({ enabled: ["obsidian"], status: {} });
    render(<TasksTab />);
    fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
    expect(await screen.findByText("No such folder")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: "Obsidian" }));
    await waitFor(() => expect(settings.task_sync_apps).toBe("[]"));
    expect(screen.queryByRole("button", { name: "Sync now" })).not.toBeInTheDocument();
  });
});
