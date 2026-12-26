import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EmailList } from "./EmailList";
import { useThreadStore } from "@/stores/threadStore";
import { useUIStore } from "@/stores/uiStore";
import { getThreadsByIds, getThreadsForAccounts } from "@/services/db/threads";

const route = vi.hoisted(() => ({ label: "all", selectedId: null as string | null }));
vi.mock("@/hooks/useRouteNavigation", () => ({
  useActiveLabel: () => route.label,
  useSelectedThreadId: () => route.selectedId,
  useActiveCategory: () => "All",
}));
vi.mock("@/router/navigate", () => ({
  navigateToThread: vi.fn(),
  navigateToLabel: vi.fn(),
  getSelectedThreadId: () => route.selectedId,
}));
const account = vi.hoisted(() => ({ accounts: [{ id: "a" }], activeAccountId: "a", unifiedInbox: false }));
vi.mock("@/stores/accountStore", () => ({
  useAccountStore: Object.assign((select: (s: typeof account) => unknown) => select(account), {
    getState: () => account,
  }),
  listedAccountIds: () => ["a"],
}));
vi.mock("@/services/accounts/ownAddresses", () => ({ collectOwnAddresses: async () => [] }));
vi.mock("@/services/emailActions", () => ({}));
const deleteAllFromSender = vi.hoisted(() => vi.fn());
vi.mock("@/services/deleteMail", () => ({ deleteAllFromSender, deleteConversations: vi.fn() }));
vi.mock("@/services/gmail/tokenManager", () => ({ getGmailClient: vi.fn() }));
vi.mock("@/services/db/connection", () => ({ getDb: vi.fn() }));
vi.mock("@/services/db/tasks", () => ({
  getTaskThreadIds: async () => new Set(),
  getReminderThreadIds: async () => new Set(),
}));
vi.mock("@/services/db/threads", () => ({
  getThreadsForAccounts: vi.fn(),
  getThreadsForCategoryAcrossAccounts: vi.fn(),
  getThreadsByIds: vi.fn(),
  getLabelsForThreadPage: async () => new Map(),
}));
vi.mock("../email/ThreadCard", () => ({
  ThreadCard: ({ thread }: { thread: { id: string; fromName?: string | null; snippet?: string | null } }) => (
    <div data-testid="row" title={`${thread.fromName}: ${thread.snippet}`}>{thread.id}</div>
  ),
}));

type Rows = Awaited<ReturnType<typeof getThreadsForAccounts>>;
const dbRows = (ids: string[], isRead = 0) =>
  ids.map((id) => ({ id, account_id: "a", is_read: isRead, message_count: 1 })) as unknown as Rows;
const shown = () => screen.queryAllByTestId("row").map((el) => el.textContent);

// jsdom has no layout to scroll
Element.prototype.scrollIntoView = vi.fn();

describe("EmailList", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    route.label = "all";
    route.selectedId = null;
    useUIStore.setState({ readFilter: "all" });
    useThreadStore.setState({ cachedThreads: new Map(), selectedThreadIds: new Set() });
    useThreadStore.getState().setThreads([]);
    useThreadStore.getState().clearSearch();
    vi.mocked(getThreadsForAccounts).mockResolvedValue(dbRows(["m1", "m2", "m3"]));
  });

  it("keeps the results and the selection while the same search runs again", async () => {
    vi.mocked(getThreadsByIds).mockResolvedValue(dbRows(["h1", "h2"]));
    render(<EmailList />);
    await waitFor(() => expect(shown()).toEqual(["m1", "m2", "m3"]));

    act(() => useThreadStore.getState().setSearch("q", new Set(["h1", "h2"])));
    await waitFor(() => expect(shown()).toEqual(["h1", "h2"]));
    act(() => useThreadStore.getState().toggleThreadSelection("h2"));

    // What a finished sync does: same query, a new set of the same hits
    vi.mocked(getThreadsByIds).mockReturnValue(new Promise(() => {}));
    act(() => useThreadStore.getState().setSearch("q", new Set(["h1", "h2"])));
    expect(shown()).toEqual(["h1", "h2"]);
    expect(useThreadStore.getState().visibleThreadIds).toEqual(["h1", "h2"]);
    expect(useThreadStore.getState().selectedThreadIds).toEqual(new Set(["h2"]));

    // Another query must not start out with these rows
    act(() => useThreadStore.getState().setSearch("other", new Set(["h1"])));
    expect(shown()).toEqual([]);
  });

  it("shows and deletes mail from every sender in the selection", async () => {
    const from: Record<string, string> = { m1: "Zoe@x.test", m2: "ann@x.test", m3: "zoe@x.test" };
    vi.mocked(getThreadsForAccounts).mockResolvedValue(
      dbRows(["m1", "m2", "m3"]).map((row) => ({ ...row, from_address: from[row.id]! })),
    );
    render(<EmailList />);
    await waitFor(() => expect(shown()).toEqual(["m1", "m2", "m3"]));
    expect(screen.getByLabelText("Show all messages from this sender")).toBeDisabled();
    act(() => useThreadStore.getState().selectAll());

    fireEvent.click(screen.getByLabelText("Show all messages from these senders"), { altKey: true });
    expect(deleteAllFromSender).toHaveBeenLastCalledWith(["zoe@x.test", "ann@x.test"], ["a"]);

    fireEvent.click(screen.getByLabelText("Show all messages from these senders"));
    expect(useThreadStore.getState().searchQuery).toBe("from:ann@x.test,zoe@x.test");
    // The results start with nothing ticked; the button still means all of them
    act(() => useThreadStore.getState().clearMultiSelect());
    fireEvent.click(screen.getByLabelText("Show all messages from these senders"), { altKey: true });
    expect(deleteAllFromSender).toHaveBeenLastCalledWith(["ann@x.test", "zoe@x.test"], ["a"]);
    fireEvent.click(screen.getByLabelText("Show all messages from these senders"));
    expect(useThreadStore.getState().searchThreadIds).toBeNull();
  });

  it("shows the email a sender search found, not the conversation's newest", async () => {
    vi.mocked(getThreadsByIds).mockResolvedValue(
      dbRows(["h1"]).map((row) => ({ ...row, from_name: "Stephan", from_address: "stephan@other.test", snippet: "His reply" })),
    );
    render(<EmailList />);
    const hit = { fromName: "matchMii", fromAddress: "hello@matchmii.test", snippet: "Mine", date: 1, sentByMe: 1 };
    const matches = new Map([["h1", { messageIds: new Set(["x"]), excerpt: null, hit }]]);

    act(() => useThreadStore.getState().setSearch("from:hello@matchmii.test", new Set(["h1"]), matches));
    await waitFor(() => expect(screen.getByTestId("row")).toHaveAttribute("title", "matchMii: Mine"));

    act(() => useThreadStore.getState().setSearch("talks", new Set(["h1"]), matches));
    await waitFor(() => expect(screen.getByTestId("row")).toHaveAttribute("title", "Stephan: His reply"));
  });

  it("keeps the open mail in the unread filter until the user moves on", async () => {
    useUIStore.setState({ readFilter: "unread" });
    route.selectedId = "m2";
    const { rerender } = render(<EmailList />);
    await waitFor(() => expect(shown()).toEqual(["m1", "m2", "m3"]));

    act(() => useThreadStore.getState().updateThread("m2", { isRead: true }));
    expect(shown()).toEqual(["m1", "m2", "m3"]);

    route.selectedId = "m3";
    rerender(<EmailList width={300} />);
    expect(shown()).toEqual(["m1", "m3"]);
  });

  it("drops a mailbox that finishes loading after the user left it", async () => {
    let finishOld: (rows: Rows) => void = () => {};
    vi.mocked(getThreadsForAccounts).mockImplementation((_ids, label) =>
      label === "TRASH"
        ? Promise.resolve(dbRows(["trash-1"]))
        : new Promise((resolve) => { finishOld = resolve; }),
    );
    const { rerender } = render(<EmailList />);
    await waitFor(() => expect(getThreadsForAccounts).toHaveBeenCalled());

    route.label = "trash";
    rerender(<EmailList width={300} />);
    await waitFor(() => expect(shown()).toEqual(["trash-1"]));
    await act(async () => finishOld(dbRows(["m1"])));
    expect(shown()).toEqual(["trash-1"]);
  });

  it("reloads as many rows as the user had scrolled to", async () => {
    const ids = Array.from({ length: 80 }, (_, i) => `m${i}`);
    render(<EmailList />);
    await waitFor(() => expect(shown()).toHaveLength(3));
    act(() => useThreadStore.getState().setThreads(ids.map((id) => ({ id })) as never));

    act(() => { window.dispatchEvent(new Event("sndmail-message-sent")); });
    await waitFor(() =>
      expect(getThreadsForAccounts).toHaveBeenLastCalledWith(["a"], undefined, 80, 0, []),
    );
  });
});
