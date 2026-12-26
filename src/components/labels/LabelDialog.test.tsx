import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LabelDialog } from "./LabelDialog";
import { useLabelStore, type Label } from "@/stores/labelStore";
import { useAccountStore } from "@/stores/accountStore";
import { useThreadStore, type Thread } from "@/stores/threadStore";
import { useToastStore } from "@/stores/toastStore";
import { addThreadLabel, removeThreadLabel } from "@/services/emailActions";
import { getSenderLabelIds, labelSender, stopLabelingSender } from "@/services/labels/labelSender";

vi.mock("@/router/navigate", () => ({ getActiveLabel: () => "inbox" }));
vi.mock("@/services/emailActions", () => ({
  addThreadLabel: vi.fn(async () => ({ success: true })),
  removeThreadLabel: vi.fn(async () => ({ success: true })),
  runBulkAction: async (targets: unknown[], run: (t: unknown) => Promise<unknown>) => {
    let failed = 0;
    for (const target of targets) await run(target).catch(() => { failed++; });
    return { failed };
  },
}));
vi.mock("@/services/labels/labelSender", () => ({
  getSenderLabelIds: vi.fn(async () => []),
  labelSender: vi.fn(async () => ({ labeled: 3, failed: 0 })),
  stopLabelingSender: vi.fn(async () => {}),
}));

const label = (accountId: string, id: string, name: string): Label =>
  ({ id, accountId, name, type: "user", colorBg: null, colorFg: null, sortOrder: 0 });
const thread = (id: string, accountId: string, labelIds: string[]) => ({ id, accountId, labelIds }) as Thread;
const ensureLabel = vi.fn(async (accountId: string) => `new-${accountId}`);

function open(name: string, detail: unknown) {
  act(() => { window.dispatchEvent(new CustomEvent(name, { detail })); });
}

beforeEach(() => {
  vi.clearAllMocks();
  useToastStore.getState().clear();
  useAccountStore.setState({
    activeAccountId: "a",
    accounts: [{ id: "a", provider: "gmail_api" }, { id: "b", provider: "gmail_api" }, { id: "f", provider: "imap" }] as never,
  });
  useLabelStore.setState({
    ensureLabel,
    labelsByAccount: {
      a: [label("a", "Label_1", "Work"), label("a", "Label_2", "Family")],
      b: [label("b", "Label_1", "Holidays"), label("b", "Label_9", "work")],
    },
  });
  const threads = [
    thread("t1", "a", ["INBOX", "Label_1"]), thread("t2", "a", ["INBOX"]),
    thread("t3", "b", ["INBOX"]), thread("t4", "f", ["INBOX"]),
  ];
  useThreadStore.setState({ threadMap: new Map(threads.map((t) => [t.id, t])), cachedThreads: new Map() });
  render(<LabelDialog />);
});

describe("LabelDialog", () => {
  it("shows the labels of the email's own account and what it already has", async () => {
    open("sndmail-label-threads", { threadIds: ["t1"] });
    expect(screen.getByRole("option", { name: "Work" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("option", { name: "Family" })).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByText("Holidays")).toBeNull();
    fireEvent.click(screen.getByText("Work"));
    await waitFor(() => expect(removeThreadLabel).toHaveBeenCalledWith("a", "t1", "Label_1"));
  });

  it("labels a selection across accounts with each account's own id", async () => {
    open("sndmail-label-threads", { threadIds: ["t1", "t2", "t3"] });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option")).toHaveAttribute("aria-checked", "mixed");
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    await waitFor(() => expect(vi.mocked(addThreadLabel).mock.calls).toEqual([["a", "t2", "Label_1"], ["b", "t3", "Label_9"]]));
  });

  it("creates a label that does not exist yet", async () => {
    open("sndmail-label-threads", { threadIds: ["t2"] });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Taxes" } });
    fireEvent.click(screen.getByText("Create “Taxes”"));
    await waitFor(() => expect(addThreadLabel).toHaveBeenCalledWith("a", "t2", "new-a"));
    expect(ensureLabel).toHaveBeenCalledWith("a", "Taxes");
  });

  it("says so when the account has folders instead of labels", () => {
    open("sndmail-label-threads", { threadIds: ["t4"] });
    expect(screen.getByText(/uses folders instead of labels/)).toBeInTheDocument();
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("reports a refused label", async () => {
    vi.mocked(addThreadLabel).mockResolvedValueOnce({ success: false, error: "no" });
    open("sndmail-label-threads", { threadIds: ["t2"] });
    fireEvent.click(screen.getByText("Family"));
    await waitFor(() => expect(useToastStore.getState().toasts[0]?.title).toContain("Could not add the label"));
  });

  it("labels a sender, and stops when chosen again", async () => {
    open("sndmail-label-sender", { accountId: "a", address: "bob@x.com" });
    fireEvent.click(await screen.findByText("Work"));
    await waitFor(() => expect(labelSender).toHaveBeenCalledWith("a", "bob@x.com", { id: "Label_1", name: "Work" }));

    vi.mocked(getSenderLabelIds).mockResolvedValueOnce(["Label_1"]);
    open("sndmail-label-sender", { accountId: "a", address: "bob@x.com" });
    await waitFor(() => expect(screen.getByRole("option", { name: "Work" })).toHaveAttribute("aria-checked", "true"));
    fireEvent.click(screen.getByText("Work"));
    await waitFor(() => expect(stopLabelingSender).toHaveBeenCalledWith("a", "bob@x.com", "Label_1"));
  });

  it("leaves the email readable: beside its row, nothing over the window, a click outside closes it", async () => {
    const row = document.createElement("div");
    row.dataset.threadId = "t2";
    document.body.append(row);
    const at = (top: number) => {
      row.getBoundingClientRect = () => ({ left: 200, top, bottom: top + 60, width: 340 }) as DOMRect;
      open("sndmail-label-threads", { threadIds: ["t2"] });
      const box = screen.getByRole("dialog").parentElement!;
      return { top: box.style.top, bottom: box.style.bottom };
    };
    expect(document.querySelector(".glass-backdrop")).toBeNull();
    expect(at(100)).toEqual({ top: "164px", bottom: "" });
    expect(document.querySelector(".glass-backdrop")).toBeNull();
    expect(at(window.innerHeight - 80)).toEqual({ top: "", bottom: "84px" });
    fireEvent.pointerDown(row);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    row.remove();
  });
});
