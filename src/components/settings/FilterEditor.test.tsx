import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FilterEditor } from "./FilterEditor";
import { insertFilter, updateFilter } from "@/services/db/filters";
import { useAccountStore } from "@/stores/accountStore";

const rule = {
  id: "r1", account_id: "a", name: "Bob", is_enabled: 1, sort_order: 0, created_at: 0,
  criteria_json: '{"from":"bob@x.com","subject":"hi"}', actions_json: '{"archive":true}',
};
vi.mock("@/services/db/filters", () => ({
  getFiltersForAccount: vi.fn(async () => [rule]),
  insertFilter: vi.fn(async () => "id"),
  updateFilter: vi.fn(async () => {}),
  deleteFilter: vi.fn(async () => {}),
}));
vi.mock("@/services/db/labels", () => ({ getLabelsForAccount: vi.fn(async () => []) }));

beforeEach(() => {
  vi.clearAllMocks();
  useAccountStore.setState({ activeAccountId: "a" });
  render(<FilterEditor />);
});

describe("FilterEditor", () => {
  it("changes a rule, dropping what was cleared", async () => {
    await screen.findByText("Bob");
    fireEvent.click(document.querySelector(".lucide-pencil")!.closest("button")!);
    fireEvent.change(screen.getByPlaceholderText("Subject contains..."), { target: { value: " " } });
    fireEvent.click(screen.getByLabelText("Notify me"));
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    await waitFor(() => expect(updateFilter).toHaveBeenCalledWith("r1", {
      name: "Bob", criteria: { from: "bob@x.com" }, actions: { archive: true, notify: true },
    }));
    await screen.findByText("+ Add filter");
  });

  it("adds a rule to the active account", async () => {
    fireEvent.click(await screen.findByText("+ Add filter"));
    fireEvent.change(screen.getByPlaceholderText("Name this rule"), { target: { value: "News" } });
    fireEvent.click(screen.getByLabelText("Star"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(insertFilter).toHaveBeenCalledWith({ accountId: "a", name: "News", criteria: {}, actions: { star: true } }));
  });
});
