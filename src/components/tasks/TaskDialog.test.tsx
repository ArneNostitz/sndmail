import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TaskDialog } from "./TaskDialog";
import { useTaskStore } from "@/stores/taskStore";
import { insertTask, updateTask, type DbTask } from "@/services/db/tasks";
import { TASKS_CHANGED_EVENT } from "@/services/tasks/taskSource";

vi.mock("@/services/db/tasks", () => ({
  insertTask: vi.fn().mockResolvedValue("new"),
  updateTask: vi.fn().mockResolvedValue(undefined),
  getIncompleteTaskCount: vi.fn().mockResolvedValue(1),
}));

const due = Math.floor(new Date(2026, 11, 30, 15, 30).getTime() / 1000);
const task = {
  id: "t1", title: "Old text", description: "a note", priority: "high", due_date: due, due_has_time: 1, source_anchor: null,
} as DbTask;
const selection = {
  accountId: "a", threadId: "th", text: "StalledRequest: 30s", messageId: "m", rfcMessageId: null, anchor: null,
};
const title = () => screen.getByLabelText<HTMLTextAreaElement>("What needs to be done?");

describe("TaskDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTaskStore.setState({ taskDialog: null });
  });

  it("asks for the text, with the email's words ready to be typed over", async () => {
    useTaskStore.getState().openTaskDialog({ selection });
    render(<TaskDialog />);
    expect(title().value).toBe("StalledRequest: 30s");
    await waitFor(() => expect(title().selectionEnd).toBe(title().value.length));
    expect(title()).toHaveFocus();
    fireEvent.change(title(), { target: { value: "Fix the slow query" } });
    expect(screen.getByText("StalledRequest: 30s")).toBeInTheDocument();
    fireEvent.keyDown(title(), { key: "Enter" });
    await waitFor(() => expect(insertTask).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Fix the slow query", threadId: "th" }),
    ));
    await waitFor(() => expect(useTaskStore.getState().taskDialog).toBeNull());
  });

  it("creates nothing when cancelled or left empty", () => {
    useTaskStore.getState().openTaskDialog({ selection });
    render(<TaskDialog />);
    fireEvent.change(title(), { target: { value: "  " } });
    fireEvent.keyDown(title(), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(insertTask).not.toHaveBeenCalled();
    expect(useTaskStore.getState().taskDialog).toBeNull();
  });

  it("edits a task, keeping its time when only the day changes", async () => {
    const changed = vi.fn();
    window.addEventListener(TASKS_CHANGED_EVENT, changed);
    useTaskStore.getState().openTaskDialog({ task });
    render(<TaskDialog />);
    fireEvent.change(title(), { target: { value: "New text" } });
    fireEvent.change(screen.getByLabelText("Due date"), { target: { value: "2027-01-02" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(changed).toHaveBeenCalled());
    expect(updateTask).toHaveBeenCalledWith("t1", {
      title: "New text", description: "a note", priority: "high",
      dueDate: Math.floor(new Date(2027, 0, 2, 15, 30).getTime() / 1000),
      dueHasTime: true,
    });
    window.removeEventListener(TASKS_CHANGED_EVENT, changed);
  });

  it("takes a day without a time, and a time without a day as today", async () => {
    useTaskStore.getState().openTaskDialog({ selection });
    render(<TaskDialog />);
    fireEvent.change(screen.getByLabelText("Time (optional)"), { target: { value: "18:00" } });
    expect(screen.getByRole("button", { name: "Today" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "No time" }));
    fireEvent.change(screen.getByLabelText("Due date"), { target: { value: "2027-01-02" } });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(insertTask).toHaveBeenCalledWith(expect.objectContaining({
      dueDate: new Date(2027, 0, 2).getTime() / 1000, dueHasTime: false,
    })));
  });

  it("keeps keys away from the mail shortcuts behind it", () => {
    const shortcut = vi.fn();
    window.addEventListener("keydown", shortcut);
    useTaskStore.getState().openTaskDialog({ task });
    render(<TaskDialog />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Save" }), { key: "e" });
    fireEvent.keyDown(title(), { key: "Escape" });
    expect(shortcut).not.toHaveBeenCalled();
    expect(useTaskStore.getState().taskDialog).toBeNull();
    window.removeEventListener("keydown", shortcut);
  });
});
