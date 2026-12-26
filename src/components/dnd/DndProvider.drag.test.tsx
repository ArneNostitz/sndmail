import { act, render } from "@testing-library/react";
import type { DragEndEvent, DragStartEvent } from "@dnd-kit/core";
import { DndProvider } from "./DndProvider";
import { useThreadStore, type Thread } from "@/stores/threadStore";
import { useAccountStore } from "@/stores/accountStore";
import { addThreadLabel, removeThreadLabel } from "@/services/emailActions";

const handlers = vi.hoisted(() => ({
  start: (_: DragStartEvent) => {},
  end: async (_: DragEndEvent) => {},
}));
vi.mock("@dnd-kit/core", () => ({
  DndContext: (props: { onDragStart: typeof handlers.start; onDragEnd: typeof handlers.end }) => {
    handlers.start = props.onDragStart;
    handlers.end = props.onDragEnd;
    return null;
  },
  DragOverlay: () => null,
  PointerSensor: class {},
  useSensor: vi.fn(),
  useSensors: vi.fn(),
}));
vi.mock("@/services/emailActions", () => ({ addThreadLabel: vi.fn(), removeThreadLabel: vi.fn() }));

it("moves a dragged search hit in the mailbox it belongs to", async () => {
  useAccountStore.setState({ activeAccountId: "active" });
  useThreadStore.getState().cacheThread({ id: "hit", accountId: "other" } as Thread);
  render(<DndProvider>{null}</DndProvider>);

  act(() => handlers.start({
    active: { data: { current: { threadIds: ["hit"], sourceLabel: "inbox" } } },
  } as unknown as DragStartEvent));
  await act(() => handlers.end({ over: { id: "Receipts" } } as unknown as DragEndEvent));

  expect(addThreadLabel).toHaveBeenCalledWith("other", "hit", "Receipts");
  expect(removeThreadLabel).toHaveBeenCalledWith("other", "hit", "INBOX");
});
