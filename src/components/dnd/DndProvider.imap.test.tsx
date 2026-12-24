import { act, render } from "@testing-library/react";
import type { DragEndEvent, DragStartEvent } from "@dnd-kit/core";
import { DndProvider } from "./DndProvider";
import { useAccountStore } from "@/stores/accountStore";
import { useThreadStore } from "@/stores/threadStore";
import * as actions from "@/services/emailActions";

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
  const removeThreads = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useAccountStore.setState({
      activeAccountId: "gmail",
      accounts: [{ id: "gmail", provider: "gmail_api" }, { id: "imap", provider: "imap" }] as never,
    });
    useThreadStore.setState({ threadMap: new Map([["t1", { id: "t1", accountId: "imap" }]]) as never, removeThreads });
  });

  it("moves on IMAP, in the thread's own mailbox", async () => {
    await drop("folder-Work");

    expect(actions.moveImapThread).toHaveBeenCalledWith("imap", "t1", [], "folder-Work");
    expect(actions.addThreadLabel).not.toHaveBeenCalled();
    expect(removeThreads).toHaveBeenCalledWith(["t1"]);
  });

  it("keeps the row when the server refuses", async () => {
    vi.mocked(actions.moveImapThread).mockResolvedValueOnce({ success: false, error: "no" });
    await drop("folder-Work");

    expect(removeThreads).toHaveBeenCalledWith([]);
  });

  it("does nothing on Snoozed, which needs a time", async () => {
    await drop("snoozed");

    expect(actions.moveImapThread).not.toHaveBeenCalled();
    expect(removeThreads).not.toHaveBeenCalled();
  });
});
