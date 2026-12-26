import { act, render } from "@testing-library/react";
import type { DragEndEvent, DragStartEvent } from "@dnd-kit/core";
import { DndProvider } from "./DndProvider";
import { useAccountStore } from "@/stores/accountStore";
import { useThreadStore } from "@/stores/threadStore";
import * as actions from "@/services/emailActions";
import { UndoGroup } from "@/services/undo";

let handlers: { onDragStart: (e: DragStartEvent) => void; onDragEnd: (e: DragEndEvent) => Promise<void> };

vi.mock("@dnd-kit/core", () => ({
  DndContext: (props: typeof handlers) => { handlers = props; return null; },
  DragOverlay: () => null,
  PointerSensor: class {},
  useSensor: vi.fn(),
  useSensors: vi.fn(),
}));
vi.mock("@/services/emailActions", () => {
  const ok = () => vi.fn(() => Promise.resolve({ success: true }));
  return {
    addThreadLabel: ok(), removeThreadLabel: ok(), moveImapThread: ok(),
    spamThread: ok(), starThread: ok(), trashThread: ok(),
  };
});

async function drop(target: string, source = "inbox") {
  render(<DndProvider>{null}</DndProvider>);
  act(() => handlers.onDragStart({
    active: { data: { current: { threadIds: ["t1"], sourceLabel: source } } },
  } as unknown as DragStartEvent));
  await act(() => handlers.onDragEnd({ over: { id: target } } as unknown as DragEndEvent));
}

describe("dropping a conversation on a folder", () => {
  const beginThreadRemoval = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useAccountStore.setState({
      activeAccountId: "imap",
      accounts: [{ id: "gmail", provider: "gmail_api" }, { id: "imap", provider: "imap" }] as never,
    });
    useThreadStore.setState({ threadMap: new Map([["t1", { id: "t1", accountId: "imap" }]]) as never, beginThreadRemoval });
  });

  it("moves on IMAP, in the thread's own mailbox", async () => {
    await drop("folder-Work");

    expect(actions.moveImapThread).toHaveBeenCalledWith("imap", "t1", [], "folder-Work", undefined, expect.any(UndoGroup));
    expect(actions.addThreadLabel).not.toHaveBeenCalled();
    expect(beginThreadRemoval).toHaveBeenCalledWith(["t1"], expect.objectContaining({ kind: "move" }));
  });

  it("keeps the row when the server refuses", async () => {
    vi.mocked(actions.moveImapThread).mockResolvedValueOnce({ success: false, error: "no" });
    await drop("folder-Work");

    expect(beginThreadRemoval).toHaveBeenCalledWith([], expect.anything());
  });

  it("refuses a label of another mailbox, where the id means something else", async () => {
    useAccountStore.setState({ activeAccountId: "gmail" });
    await drop("Label_1");

    expect(actions.moveImapThread).not.toHaveBeenCalled();
    expect(beginThreadRemoval).not.toHaveBeenCalled();
  });

  it("still moves mail of another mailbox to a system folder", async () => {
    useAccountStore.setState({ activeAccountId: "gmail" });
    await drop("trash");

    expect(actions.trashThread).toHaveBeenCalledWith("imap", "t1", [], expect.any(UndoGroup));
  });

  it("does nothing on Snoozed, which needs a time", async () => {
    await drop("snoozed");

    expect(actions.moveImapThread).not.toHaveBeenCalled();
    expect(beginThreadRemoval).not.toHaveBeenCalled();
  });
});
