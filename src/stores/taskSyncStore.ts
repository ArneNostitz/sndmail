import { create } from "zustand";
import type { TaskAppId } from "@/services/tasks/sync/types";

export type TaskSyncState = "syncing" | "synced" | "waiting" | "failed";

export interface TaskSyncStatus {
  state: TaskSyncState;
  /** Why it is waiting or failed, in words for the user. */
  detail?: string;
  /** Milliseconds, set once synced. */
  at?: number;
}

interface TaskSyncStore {
  enabled: TaskAppId[];
  status: Partial<Record<TaskAppId, TaskSyncStatus>>;
  setEnabled: (enabled: TaskAppId[]) => void;
  setStatus: (app: TaskAppId, status: TaskSyncStatus) => void;
}

/** Which todo apps tasks are synced with, and how the last sync went. */
export const useTaskSyncStore = create<TaskSyncStore>((set) => ({
  enabled: [],
  status: {},
  setEnabled: (enabled) => set({ enabled }),
  setStatus: (app, status) => set((state) => ({ status: { ...state.status, [app]: status } })),
}));
