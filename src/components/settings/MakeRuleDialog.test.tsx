import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MakeRuleDialog } from "./MakeRuleDialog";
import { insertFilter } from "@/services/db/filters";
import { getLabelsForAccount } from "@/services/db/labels";
import { useToastStore } from "@/stores/toastStore";

vi.mock("@/services/db/filters", () => ({ insertFilter: vi.fn(async () => "id"), updateFilter: vi.fn() }));
vi.mock("@/services/db/labels", () => ({
  getLabelsForAccount: vi.fn(async () => [{ id: "Label_1", name: "Work", type: "user" }, { id: "INBOX", name: "Inbox", type: "system" }]),
}));

function open(address = "bob@x.com") {
  act(() => { window.dispatchEvent(new CustomEvent("sndmail-make-rule", { detail: { accountId: "b", address } })); });
}

beforeEach(() => {
  vi.clearAllMocks();
  useToastStore.getState().clear();
  render(<MakeRuleDialog />);
});

describe("MakeRuleDialog", () => {
  it("saves a rule for the sender in the email's own account", async () => {
    open();
    expect(screen.getByPlaceholderText("From contains...")).toHaveValue("bob@x.com");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.change(await screen.findByLabelText("Apply label"), { target: { value: "Label_1" } });
    fireEvent.click(screen.getByLabelText("Archive"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(insertFilter).toHaveBeenCalledWith({
      accountId: "b", name: "bob@x.com", criteria: { from: "bob@x.com" }, actions: { applyLabel: "Label_1", archive: true },
    }));
    expect(getLabelsForAccount).toHaveBeenCalledWith("b");
    await waitFor(() => expect(screen.queryByText("Make rule")).toBeNull());
    expect(useToastStore.getState().toasts[0]).toMatchObject({ kind: "success", title: "Rule saved for bob@x.com" });
  });

  it("offers what else can be done to an email", async () => {
    open();
    for (const name of ["Add to Tasks", "Mark as important", "Pin to top"]) fireEvent.click(screen.getByLabelText(name));
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "Updates" } });
    fireEvent.change(screen.getByLabelText("Snooze until"), { target: { value: "weekend" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(insertFilter).toHaveBeenCalledWith(expect.objectContaining({
      actions: { addTask: true, important: true, pin: true, category: "Updates", snooze: "weekend" },
    })));
  });

  it("stays open with an error when saving fails", async () => {
    vi.mocked(insertFilter).mockRejectedValueOnce(new Error("locked"));
    open();
    fireEvent.click(screen.getByLabelText("Star"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(useToastStore.getState().toasts[0]).toMatchObject({ kind: "error" }));
    expect(screen.getByLabelText("Star")).toBeChecked();
  });

  it("keeps keys away from the mail list and closes on Escape", async () => {
    const onKey = vi.fn();
    window.addEventListener("keydown", onKey);
    open();
    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), { key: "e" });
    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), { key: "Escape" });
    window.removeEventListener("keydown", onKey);
    expect(onKey).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText("Make rule")).toBeNull());
  });

  it("starts fresh for the next sender", async () => {
    open();
    fireEvent.click(screen.getByLabelText("Trash"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText("Make rule")).toBeNull());
    open("ann@y.com");
    expect(screen.getByPlaceholderText("From contains...")).toHaveValue("ann@y.com");
    expect(screen.getByLabelText("Trash")).not.toBeChecked();
  });
});
