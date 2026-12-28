import { create } from "zustand";
import type { DbTask, TaskPriority } from "@/services/db/tasks";
import type { TaskSelection } from "@/services/tasks/emailTask";

/** Either a task to edit or the selected text to make one from. */
export interface TaskDialogRequest {
  key: number;
  task?: DbTask;
  selection?: TaskSelection;
  /** Start in the date instead of the text. */
  focusDue?: boolean;
}

let taskDialogKey = 0;

export type TaskGroupBy = "none" | "priority" | "dueDate" | "tag";
export type TaskFilterStatus = "all" | "incomplete" | "completed";

interface TaskState {
  tasks: DbTask[];
  threadTasks: DbTask[];
  selectedTaskId: string | null;
  /** The task whose line to its email text is drawn. */
  hoveredTaskId: string | null;
  /** A task whose text the open email should scroll to. */
  revealTask: DbTask | null;
  taskDialog: TaskDialogRequest | null;
  incompleteCount: number;
  groupBy: TaskGroupBy;
  filterStatus: TaskFilterStatus;
  filterPriority: TaskPriority | "all";
  searchQuery: string;

  setTasks: (tasks: DbTask[]) => void;
  setThreadTasks: (tasks: DbTask[]) => void;
  addTask: (task: DbTask) => void;
  updateTaskInStore: (id: string, updates: Partial<DbTask>) => void;
  removeTask: (id: string) => void;
  setSelectedTaskId: (id: string | null) => void;
  setHoveredTaskId: (id: string | null) => void;
  /** Draw a task's line for a moment, as if it were hovered. */
  flashTask: (id: string, ms: number) => void;
  requestReveal: (task: DbTask | null) => void;
  openTaskDialog: (request: Omit<TaskDialogRequest, "key">) => void;
  closeTaskDialog: () => void;
  setIncompleteCount: (count: number) => void;
  setGroupBy: (groupBy: TaskGroupBy) => void;
  setFilterStatus: (status: TaskFilterStatus) => void;
  setFilterPriority: (priority: TaskPriority | "all") => void;
  setSearchQuery: (query: string) => void;
}

export const useTaskStore = create<TaskState>((set, get) => ({
  tasks: [],
  threadTasks: [],
  selectedTaskId: null,
  hoveredTaskId: null,
  revealTask: null,
  taskDialog: null,
  incompleteCount: 0,
  groupBy: "none",
  filterStatus: "incomplete",
  filterPriority: "all",
  searchQuery: "",

  setTasks: (tasks) => set({ tasks }),
  setThreadTasks: (threadTasks) => set({ threadTasks }),
  addTask: (task) =>
    set((state) => ({
      tasks: [task, ...state.tasks],
      incompleteCount: task.is_completed ? state.incompleteCount : state.incompleteCount + 1,
    })),
  updateTaskInStore: (id, updates) =>
    set((state) => {
      const updateList = (list: DbTask[]) =>
        list.map((t) => (t.id === id ? { ...t, ...updates } : t));
      let countDelta = 0;
      if (updates.is_completed !== undefined) {
        const existing = state.tasks.find((t) => t.id === id) ?? state.threadTasks.find((t) => t.id === id);
        if (existing) {
          if (updates.is_completed && !existing.is_completed) countDelta = -1;
          if (!updates.is_completed && existing.is_completed) countDelta = 1;
        }
      }
      return {
        tasks: updateList(state.tasks),
        threadTasks: updateList(state.threadTasks),
        incompleteCount: state.incompleteCount + countDelta,
      };
    }),
  removeTask: (id) =>
    set((state) => {
      const removed = state.tasks.find((t) => t.id === id);
      const countDelta = removed && !removed.is_completed ? -1 : 0;
      return {
        tasks: state.tasks.filter((t) => t.id !== id),
        threadTasks: state.threadTasks.filter((t) => t.id !== id),
        selectedTaskId: state.selectedTaskId === id ? null : state.selectedTaskId,
        incompleteCount: state.incompleteCount + countDelta,
      };
    }),
  setSelectedTaskId: (selectedTaskId) => set({ selectedTaskId }),
  setHoveredTaskId: (hoveredTaskId) => set({ hoveredTaskId }),
  flashTask: (id, ms) => {
    set({ hoveredTaskId: id });
    setTimeout(() => {
      if (get().hoveredTaskId === id) set({ hoveredTaskId: null });
    }, ms);
  },
  // Copied so asking twice for the same task is two requests. A task made
  // from a whole conversation has no text to go to.
  requestReveal: (task) => set({ revealTask: task?.source_anchor ? { ...task } : null }),
  openTaskDialog: (request) => set({ taskDialog: { ...request, key: ++taskDialogKey } }),
  closeTaskDialog: () => set({ taskDialog: null }),
  setIncompleteCount: (incompleteCount) => set({ incompleteCount }),
  setGroupBy: (groupBy) => set({ groupBy }),
  setFilterStatus: (status) => set({ filterStatus: status }),
  setFilterPriority: (priority) => set({ filterPriority: priority }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
}));
