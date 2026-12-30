import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ThreadTasksSection } from "./ThreadTasksSection";
import { useTaskStore } from "@/stores/taskStore";
import { useUIStore } from "@/stores/uiStore";
import { insertTask } from "@/services/db/tasks";
import { TASKS_CHANGED_EVENT } from "@/services/tasks/taskSource";

vi.mock("@/services/db/tasks", () => ({
  insertTask: vi.fn().mockResolvedValue("new"),
  getIncompleteTaskCount: vi.fn().mockResolvedValue(3),
  getSubtasks: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/services/db/settings", () => ({
  setSetting: vi.fn().mockResolvedValue(undefined),
  getSetting: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/router/navigate", () => ({ navigateToLabel: vi.fn() }));

describe("ThreadTasksSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTaskStore.setState({ threadTasks: [] });
    useUIStore.setState({ collapsedDetails: [] });
  });

  it("offers a task field on an email without tasks, and links what is typed", async () => {
    const changed = vi.fn();
    window.addEventListener(TASKS_CHANGED_EVENT, changed);
    render(<ThreadTasksSection accountId="a" threadId="th" />);
    const field = screen.getByLabelText<HTMLInputElement>("Add a task…");
    fireEvent.change(field, { target: { value: "Call back" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(insertTask).toHaveBeenCalledWith({
      accountId: "a", title: "Call back", threadId: "th", threadAccountId: "a",
    }));
    await waitFor(() => expect(field.value).toBe(""));
    expect(changed).toHaveBeenCalled();
    window.removeEventListener(TASKS_CHANGED_EVENT, changed);
  });

  it("keeps the text when the task could not be saved", async () => {
    vi.mocked(insertTask).mockRejectedValueOnce(new Error("locked"));
    render(<ThreadTasksSection accountId="a" threadId="th" />);
    const field = screen.getByLabelText<HTMLInputElement>("Add a task…");
    fireEvent.change(field, { target: { value: "Call back" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(field).not.toBeDisabled());
    expect(field.value).toBe("Call back");
  });

  it("folds and unfolds from its heading", () => {
    render(<ThreadTasksSection accountId="a" threadId="th" />);
    const heading = screen.getByRole("button", { name: "Tasks" });
    expect(heading).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(heading);
    expect(heading).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("Add a task…")).not.toBeInTheDocument();
  });
});
